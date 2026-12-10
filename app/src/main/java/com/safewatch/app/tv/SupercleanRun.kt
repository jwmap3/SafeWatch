package com.safewatch.app.tv

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Typeface
import android.media.MediaMetadataRetriever
import android.util.Log
import com.safewatch.app.data.Prefs
import com.safewatch.core.ClaudeApi
import com.safewatch.core.Cue
import com.safewatch.core.FilterSettings
import com.safewatch.core.Superclean
import com.safewatch.core.Tag
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.math.ceil

/**
 * A Superclean: on top of the phone's own checks, Claude looks at the video's pictures (small frames, two
 * seconds apart, nine to a sheet) and reads its captions, and says where the things the family chose to take
 * out are, including the moments they picked from the title's Parents Guide. Then it takes a closer look at
 * each place it found something, half a second at a time, so only the moment itself is blurred and anything
 * that turns out not to be it is left in. Used only when the viewer asks for it, with their own Anthropic API
 * key, billed to their Anthropic account.
 */
class SupercleanRun(
    private val context: Context,
    private val settings: FilterSettings,
    private val wishes: Superclean.Wishes,
    private val report: (step: String, percent: Int, detail: String) -> Unit,
    private val check: () -> Unit,
) {
    /** What Claude found; [finished] is false when it stopped part way (the key was refused). */
    data class Result(val tags: List<Tag>, val note: String, val finished: Boolean = true,
                      /** What each scene and word was, for the list the viewer can read before watching. */
                      val removals: List<com.safewatch.core.Removal> = emptyList())

    private val found = java.util.Collections.synchronizedList(ArrayList<com.safewatch.core.Removal>())

    private val api = claude(context)
    @Volatile private var keyRefused = false
    @Volatile private var failedParts = 0

    fun run(video: File, durationMs: Long, cues: List<Cue>): Result {
        val step = stepFor(durationMs)
        val looks = wishes.pictureChoices.isNotEmpty() || wishes.guide.isNotEmpty()
        val reads = wishes.wordChoices.isNotEmpty() || wishes.guide.isNotEmpty()
        val scenes = if (looks) pictures(video, durationMs, step) else emptyList()
        if (keyRefused) return Result(emptyList(), "Superclean stopped: the Claude key was not accepted", finished = false)
        val mutes = if (reads && cues.isNotEmpty()) words(cues) else emptyList()
        if (keyRefused) return Result(scenes, "Superclean stopped part way: the Claude key was not accepted", finished = false, removals = found.toList())
        val missed = failedParts
        val verb = if (wishes.cut) "cut" else "blur"
        val note = "Superclean: Claude found ${scenes.size} ${if (scenes.size == 1) "scene" else "scenes"} to $verb and " +
            "${mutes.size} ${if (mutes.size == 1) "place" else "places"} to mute" +
            (if (reads && cues.isEmpty()) " (no captions to read)" else "") +
            (if (missed > 0) "; $missed ${if (missed == 1) "part" else "parts"} of the video could not be checked by Claude" else "")
        return Result(scenes + mutes, note, removals = found.toList())
    }

    // ---- Pictures ----

    private fun pictures(video: File, durationMs: Long, step: Long): List<Tag> {
        val perSheet = Superclean.ACROSS * Superclean.DOWN
        val times = (0 until ceil(durationMs.toDouble() / step).toInt()).map { it * step }
        val sheets = times.chunked(perSheet)
        val batches = sheets.chunked(SHEETS_PER_CALL)
        val system = Superclean.pictureSystem(wishes)
        val pool = Executors.newFixedThreadPool(3)
        val flags = ArrayList<Superclean.Flag>()
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(video.absolutePath)
            val pending = ArrayList<java.util.concurrent.Future<List<Superclean.Flag>>>()
            var made = 0
            val started = android.os.SystemClock.elapsedRealtime()
            val answered = java.util.concurrent.atomic.AtomicInteger(0)
            for (batch in batches) {
                val images = batch.map { sheet ->
                    check()
                    made += sheet.size
                    val spent = (android.os.SystemClock.elapsedRealtime() - started).coerceAtLeast(1)
                    val rate = made * 1000.0 / spent
                    report("Check 2 of 2: getting pictures ready for Claude", (made * 100L / times.size).toInt(),
                        "Picture ${"%,d".format(made)} of ${"%,d".format(times.size)}" +
                            (if (spent > 2000) " · ${"%.0f".format(rate)} a second" else "") +
                            " · Claude has answered ${answered.get()} of ${batches.size}")
                    sheetOf(retriever, sheet)
                }
                pending += pool.submit(Callable { askAboutPictures(system, images).also { answered.incrementAndGet() } })
                // Answers are collected as they come, so pictures are never held for long.
                while (pending.size > 3) flags += pending.removeAt(0).get()
                if (keyRefused) break
            }
            pending.forEachIndexed { i, f ->
                report("Check 2 of 2: Claude is looking at the pictures", 90 + i * 10 / maxOf(1, pending.size),
                    "Claude has answered ${answered.get()} of ${batches.size}")
                flags += f.get()
            }
            if (keyRefused) {
                found += Superclean.removals(flags, step, wishes)
                return Superclean.scenes(flags, step, wishes)
            }
            return closer(retriever, flags, step, durationMs, pool)
        } finally {
            pool.shutdownNow()
            try { retriever.release() } catch (e: Exception) { /* already released */ }
        }
    }

    /**
     * The closer look: each place the first look flagged, at frames half a second apart, sixteen to a sheet. Only
     * the frames Claude flags again are taken out, so a blur lasts as long as the moment itself, and a place that
     * turns out to have nothing in it stays in. A place Claude could not be asked about stays out, as first found.
     */
    private fun closer(retriever: MediaMetadataRetriever, first: List<Superclean.Flag>, step: Long, durationMs: Long,
                       pool: java.util.concurrent.ExecutorService): List<Tag> {
        val stretches = Superclean.stretches(first, step, wishes)
        if (stretches.isEmpty()) return emptyList()
        // Stretches go together into calls of up to six sheets, so each call's answer belongs to known stretches.
        val perSheet = Superclean.CLOSE_ACROSS * Superclean.CLOSE_DOWN
        val calls = ArrayList<List<LongRange>>()
        var current = ArrayList<LongRange>()
        var frames = 0
        for (s in stretches) {
            val n = Superclean.closeTimes(s, durationMs).size
            if (current.isNotEmpty() && frames + n > perSheet * CLOSE_SHEETS_PER_CALL) { calls += current; current = ArrayList(); frames = 0 }
            current += s
            frames += n
        }
        if (current.isNotEmpty()) calls += current
        val system = Superclean.pictureSystem(wishes, close = true)
        val flags = ArrayList<Superclean.Flag>()
        val whole = ArrayList<LongRange>(stretches.mapNotNull { Superclean.middle(it) })
        val pending = ArrayList<Pair<List<LongRange>, java.util.concurrent.Future<List<Superclean.Flag>?>>>()
        val answered = java.util.concurrent.atomic.AtomicInteger(0)
        fun collect(job: Pair<List<LongRange>, java.util.concurrent.Future<List<Superclean.Flag>?>>) {
            val got = job.second.get()
            if (got == null) whole += job.first else flags += got
        }
        calls.forEachIndexed { i, group ->
            check()
            report("Check 2 of 2: Claude is taking a closer look", i * 100 / calls.size,
                "${stretches.size} ${if (stretches.size == 1) "place" else "places"} to look at again, half a second at a time · " +
                    "Claude has answered ${answered.get()} of ${calls.size}")
            val times = group.flatMap { Superclean.closeTimes(it, durationMs) }
            val sheets = times.chunked(perSheet).map { sheetOf(retriever, it, Superclean.CLOSE_ACROSS, Superclean.CLOSE_DOWN) }
            pending += group to pool.submit(Callable<List<Superclean.Flag>?> {
                if (keyRefused) null
                else {
                    val parts = sheets.map { ClaudeApi.Part.Jpeg(it) } + ClaudeApi.Part.Text(Superclean.pictureAsk())
                    ask(system, parts, 3000)?.let { Superclean.readFlags(it) }.also { answered.incrementAndGet() }
                }
            })
            while (pending.size > 3) collect(pending.removeAt(0))
        }
        pending.forEach { collect(it) }
        // Kept in only when the first look saw it but the closer look did not.
        val kept = stretches.count { s -> flags.none { it.atMs in s } && whole.none { it.first >= s.first && it.last <= s.last } }
        Log.i("SafeWatch", "superclean: closer look at ${stretches.size} places: ${flags.size} frames to take out, $kept left in after all")
        found += Superclean.closeRemovals(flags, wishes)
        found += whole.map { r ->
            val f = first.firstOrNull { it.atMs in r } ?: first.minByOrNull { minOf(Math.abs(it.atMs - r.first), Math.abs(it.atMs - r.last)) }
            val name = f?.let { Superclean.choice(it.what)?.name } ?: if (f?.what == "guide") "From the Parents Guide" else "A scene"
            com.safewatch.core.Removal(r.first, r.last, com.safewatch.core.Removal.Kind.SCENE, name, f?.note.orEmpty(), "Claude")
        }
        return Superclean.closeScenes(flags, wishes, whole)
    }

    /** Frames in a grid ([across] by [down]), each with its time printed on it, as one JPEG. */
    private fun sheetOf(retriever: MediaMetadataRetriever, times: List<Long>, across: Int = Superclean.ACROSS,
                        down: Int = Superclean.DOWN): ByteArray {
        val sheet = Bitmap.createBitmap(CELL_W * across, CELL_H * down, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(sheet)
        canvas.drawColor(Color.BLACK)
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 18f
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
        val back = Paint().apply { color = Color.argb(200, 0, 0, 0) }
        val line = Paint().apply { color = Color.rgb(60, 60, 60) }
        times.forEachIndexed { i, t ->
            val left = (i % across) * CELL_W
            val top = (i / across) * CELL_H
            val frame = try {
                retriever.getScaledFrameAtTime(t * 1000, MediaMetadataRetriever.OPTION_CLOSEST, CELL_W, CELL_H)
            } catch (e: Exception) { null }
            if (frame != null) {
                // Fitted inside its cell, keeping its shape.
                val scale = minOf(CELL_W.toFloat() / frame.width, CELL_H.toFloat() / frame.height)
                val w = (frame.width * scale).toInt()
                val h = (frame.height * scale).toInt()
                val x = left + (CELL_W - w) / 2
                val y = top + (CELL_H - h) / 2
                canvas.drawBitmap(frame, null, Rect(x, y, x + w, y + h), null)
                frame.recycle()
            }
            val label = Superclean.label(t, tenths = across == Superclean.CLOSE_ACROSS)
            canvas.drawRect(left.toFloat(), top.toFloat(), left + text.measureText(label) + 10f, top + 24f, back)
            canvas.drawText(label, left + 5f, top + 19f, text)
            canvas.drawRect(left.toFloat(), top.toFloat(), left + 1f, top + CELL_H.toFloat(), line)
            canvas.drawRect(left.toFloat(), top.toFloat(), left + CELL_W.toFloat(), top + 1f, line)
        }
        val out = ByteArrayOutputStream()
        sheet.compress(Bitmap.CompressFormat.JPEG, 72, out)
        sheet.recycle()
        return out.toByteArray()
    }

    private fun askAboutPictures(system: String, sheets: List<ByteArray>): List<Superclean.Flag> {
        if (keyRefused) return emptyList()
        val parts = sheets.map { ClaudeApi.Part.Jpeg(it) } + ClaudeApi.Part.Text(Superclean.pictureAsk())
        val answer = ask(system, parts, 3000) ?: return emptyList()
        return Superclean.readFlags(answer)
    }

    // ---- Captions ----

    private fun words(cues: List<Cue>): List<Tag> {
        val found = ArrayList<Pair<Cue, Superclean.Mute>>()
        val chunks = cues.chunked(LINES_PER_CALL)
        val system = Superclean.wordsSystem(wishes)
        chunks.forEachIndexed { i, chunk ->
            check()
            report("Check 2 of 2: Claude is reading the captions", i * 100 / chunks.size, "Part ${i + 1} of ${chunks.size}")
            val answer = ask(system, listOf(ClaudeApi.Part.Text(Superclean.wordsAsk(chunk.map { it.text }))), 4000) ?: return@forEachIndexed
            for (mute in Superclean.readMutes(answer)) chunk.getOrNull(mute.line - 1)?.let { found += it to mute }
        }
        this.found += Superclean.wordRemovals(found)
        return Superclean.muteTags(found, settings)
    }

    /** One call to Claude, tried again if Anthropic is busy. Null when it could not be done. */
    private fun ask(system: String, parts: List<ClaudeApi.Part>, maxTokens: Int): String? {
        var wait = 4000L
        repeat(5) { attempt ->
            if (keyRefused) return null
            try {
                return api.ask(system, parts, maxTokens)
            } catch (e: ClaudeApi.Failure) {
                Log.i("SafeWatch", "superclean: ${e.message}")
                if (e.status == 401 || e.status == 403) { keyRefused = true; return null }
                if (!e.worthRetrying || attempt == 4) { failedParts++; return null }
                Thread.sleep(maxOf(wait, e.retryAfterMs))
                wait *= 2
            }
        }
        failedParts++
        return null
    }

    companion object {
        private const val CELL_W = 320
        private const val CELL_H = 180
        private const val SHEETS_PER_CALL = 10
        private const val CLOSE_SHEETS_PER_CALL = 6
        private const val LINES_PER_CALL = 250

        /**
         * The made-up key the automatic test phone uses: Claude is then the test computer's stand-in for Anthropic
         * (tools/test-site.py), so Superclean can be tried there without a real key. Real keys never go there.
         */
        private const val DEVICE_CHECK_KEY = "test-key-for-the-device-check"

        fun claude(context: Context): ClaudeApi {
            val key = Prefs.claudeKey(context)
            val model = Prefs.claudeModel(context)
            return if (key == DEVICE_CHECK_KEY) ClaudeApi(key, model, "http://10.0.2.2:8765") else ClaudeApi(key, model)
        }

        /** Frames two seconds apart, or three for videos over three hours. */
        fun stepFor(durationMs: Long): Long = if (durationMs > 3 * 3_600_000L) 3000L else 2000L

        /**
         * About what a Superclean costs, in US dollars, at Anthropic's published prices (Sonnet 5.5: $2 per
         * million tokens read and $10 written; Haiku 5.5: $0.10 and $0.50 for requests this size).
         */
        fun costEstimate(durationMs: Long, model: String): Double {
            val sheets = ceil(durationMs.toDouble() / stepFor(durationMs) / (Superclean.ACROSS * Superclean.DOWN))
            val calls = ceil(sheets / SHEETS_PER_CALL)
            // A 960 by 540 sheet is 35 by 20 tiles of 28 pixels: 700 tokens. The list of choices adds about 1,200
            // a call; captions roughly 15,000 an hour; the closer look about 25 sheets of 1,280 by 720 an hour.
            val read = sheets * 700 + calls * 1_200 + durationMs / 3_600_000.0 * (18_000 + 25 * 1_300)
            val written = calls * 300 + durationMs / 3_600_000.0 * 2_500
            return if (model == ClaudeApi.HAIKU) read * 0.10 / 1e6 + written * 0.50 / 1e6 else read * 2.0 / 1e6 + written * 10.0 / 1e6
        }

        fun costText(durationMs: Long, model: String): String {
            val dollars = costEstimate(durationMs, model)
            return if (dollars < 0.10) "a few cents" else "about $" + String.format(java.util.Locale.US, "%.2f", dollars)
        }

        /**
         * About what looking up a Parents Guide costs: a few web searches ($10 per thousand) and reading the
         * pages Claude finds (up to about 40,000 tokens).
         */
        fun guideCostText(model: String): String = if (model == ClaudeApi.HAIKU) "a few cents" else "about 10 cents"

        /**
         * Has Claude look up a title's IMDb Parents Guide. Takes a while (Claude searches the web and reads
         * the guide); call off the main thread. Throws [ClaudeApi.Failure] when it cannot be done.
         */
        fun lookUpGuide(context: Context, title: String, page: String): Superclean.Guide {
            val api = claude(context)
            val question = listOf(ClaudeApi.Part.Text(Superclean.guideAsk(title, page)))
            val answer = try {
                api.ask(Superclean.guideSystem(), question, maxTokens = 6000, timeoutMs = 240_000, tools = Superclean.GUIDE_TOOLS)
            } catch (e: ClaudeApi.Failure) {
                // An organisation can turn off Claude's reading of web pages; searching alone still finds most guides.
                if (e.status != 400) throw e
                Log.i("SafeWatch", "parents guide: ${e.message}; searching only")
                try {
                    api.ask(Superclean.guideSystem(), question, maxTokens = 6000, timeoutMs = 240_000, tools = Superclean.SEARCH_TOOLS)
                } catch (f: ClaudeApi.Failure) {
                    val said = f.message.orEmpty()
                    if (f.status == 400 && (said.contains("web search", true) || said.contains("web_search", true))) {
                        throw ClaudeApi.Failure("Web search is turned off for your Anthropic account. It can be turned back on at " +
                            "platform.claude.com/settings/capabilities.", 400)
                    }
                    throw f
                }
            }
            return Superclean.readGuide(answer)
        }
    }
}
