package com.safewatch.app.tv

import android.content.Context
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.webkit.CookieManager
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.Clock
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.transformer.AssetLoader
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultDecoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExoPlayerAssetLoader
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import com.safewatch.app.data.Prefs
import com.safewatch.app.data.TagStore
import com.safewatch.app.detect.NudityDetector
import com.safewatch.core.Action
import com.safewatch.core.CaptionFormats
import com.safewatch.core.Category
import com.safewatch.core.CleanPlan
import com.safewatch.core.CleanPlanner
import com.safewatch.core.CueTagger
import com.safewatch.core.ProfanityMatcher
import com.safewatch.core.Ranges
import com.safewatch.core.StreamInfo
import com.safewatch.core.Strictness
import com.safewatch.core.Superclean
import com.safewatch.core.Tag
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference

/**
 * Something that can be made into a clean copy: a video file on the phone, a link straight to a
 * video file, or a website's stream (HLS or DASH, given in [stream]) whose pieces are not locked.
 * [captions] are addresses of caption files that go with it. [key] is the name scenes marked for
 * it are kept under.
 */
data class CleanSource(
    val title: String,
    val key: String,
    val address: String,
    val captions: List<String> = emptyList(),
    val referrer: String = "",
    val stream: String = "",
    /** A Superclean the viewer asked for: what Claude is to take out, as [Superclean.Wishes] JSON; empty for none. */
    val superclean: String = "",
    /** The browser's own name for itself (user agent) when the video was found, since some sites only serve that browser. */
    val agent: String = "",
    /** The request headers the site's player sent for this video, to send the same. */
    val headers: Map<String, String> = emptyMap(),
) {
    /** What to send with every request for this video: the player's own headers, with the user agent and page. */
    fun requestHeaders(script: Boolean): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        out["User-Agent"] = userAgent
        if (referrer.startsWith("http")) {
            out["Referer"] = referrer
            if (script) Uri.parse(referrer).let { page -> out["Origin"] = "${page.scheme}://${page.authority}" }
        }
        for ((k, v) in headers) {
            out.keys.firstOrNull { it.equals(k, true) }?.let { out.remove(it) }
            out[k] = v
        }
        return out
    }

    val userAgent: String get() = agent.ifEmpty { CleanCopy.AGENT }

    fun toJson(): String = JSONObject().put("title", title).put("key", key).put("address", address)
        .put("captions", JSONArray(captions)).put("referrer", referrer).put("stream", stream).put("superclean", superclean).put("agent", agent)
        .put("headers", JSONObject(headers as Map<*, *>)).toString()

    companion object {
        const val HLS = "hls"
        const val DASH = "dash"

        fun fromJson(text: String): CleanSource {
            val o = JSONObject(text)
            val caps = o.optJSONArray("captions") ?: JSONArray()
            // Copies made before Superclean had "deep" for what is now a Superclean with the usual choices.
            val superclean = o.optString("superclean").ifEmpty { if (o.optBoolean("deep")) Superclean.Wishes(Superclean.DEFAULT).toJson() else "" }
            return CleanSource(o.getString("title"), o.getString("key"), o.getString("address"),
                (0 until caps.length()).map { caps.getString(it) }, o.optString("referrer"), o.optString("stream"), superclean, o.optString("agent"),
                o.optJSONObject("headers")?.let { h -> h.keys().asSequence().associateWith { k -> h.optString(k) } }.orEmpty())
        }

        /** Whether an address is a stream's manifest, and which kind. */
        fun streamKind(address: String): String = when {
            Regex("\\.m3u8(\\?|#|$)", RegexOption.IGNORE_CASE).containsMatchIn(address) -> HLS
            Regex("\\.mpd(\\?|#|$)", RegexOption.IGNORE_CASE).containsMatchIn(address) -> DASH
            else -> ""
        }

        /** Whether a video address points at a whole file that can be fetched (not a stream cut into pieces). */
        fun isWholeFile(address: String): Boolean {
            if (address.startsWith("content:") || address.startsWith("file:")) return true
            if (!address.startsWith("http")) return false
            return !Regex("\\.(m3u8|mpd|ism)(\\?|$)|/manifest", RegexOption.IGNORE_CASE).containsMatchIn(address)
        }
    }
}

/** What making a copy came to: the finished copy, or (for a Superclean to be reviewed first) a [Draft]. */
data class Made(val copy: CleanCopyFile? = null, val draft: Draft? = null) {
    val summary: String get() = copy?.summary ?: "ready for your review"
}

/** A finished clean copy, kept in the app's own storage. [source] is what it was made from, to make it again. */
data class CleanCopyFile(val file: File, val title: String, val summary: String, val madeAt: Long, val durationMs: Long, val source: CleanSource? = null) {
    val sizeText: String get() {
        val mb = file.length() / (1024.0 * 1024.0)
        return if (mb >= 1024) String.format("%.1f GB", mb / 1024) else String.format("%.0f MB", mb)
    }

    /** The cover picture made from the video, or null if there is none. */
    val thumb: File? get() = File(file.parentFile, file.nameWithoutExtension + ".jpg").takeIf { it.exists() }

    /** Where the copy is in the phone's Gallery, if it was put there. */
    val gallery: String? get() = try {
        JSONObject(File(file.parentFile, file.nameWithoutExtension + ".json").readText()).optString("gallery").takeIf { it.isNotEmpty() }
    } catch (e: Exception) { null }

    /** What was taken out, one entry per scene and word, or null for a copy made before edenOS kept this list. */
    val removed: List<com.safewatch.core.RemovedItem>? get() =
        File(file.parentFile, file.nameWithoutExtension + ".removed.json").takeIf { it.exists() }
            ?.let { try { com.safewatch.core.RemovalList.fromJson(it.readText()) } catch (e: Exception) { null } }
}

/**
 * Makes clean copies: the video with the filtering built in, so any TV can play it as an
 * ordinary file and nothing on the phone needs to be running to filter it.
 *
 * The steps: get the file; find the cursing from its captions; find nudity by checking the
 * whole video, a picture at a time; then write a new file in which the cursing is silent and
 * the nudity is blurred (or cut out, if the viewer chose Skip). Scenes marked by hand are
 * included. All of it happens on the phone.
 */
@UnstableApi
class CleanCopy(private val context: Context, private val tell: (step: String, percent: Int, detail: String) -> Unit) {
    @Volatile var cancelled = false

    // Each step reports its own 0 to 100; the viewer sees one bar for the whole copy, each step taking its share.
    private var shareFrom = 0
    private var shareTo = 100

    private fun share(from: Int, to: Int) {
        shareFrom = from
        shareTo = to
    }

    private var lastStep = ""
    private var stepStartedAt = 0L
    private var stepStartPercent = 0
    private var toldAt = 0L
    private var toldPercent = -2

    /**
     * Says how far along a step is: [percent] of the step (or -1 when it cannot tell), and [detail], how fast it
     * is going. Without a detail of its own, the time left in the step is worked out from how fast it has moved.
     * Told at most twice a second, so the screens are not redrawn for every piece of a download.
     */
    private fun report(step: String, percent: Int, detail: String = "") {
        val now = SystemClock.elapsedRealtime()
        val newStep = step != lastStep
        if (newStep) {
            lastStep = step
            stepStartedAt = now
            stepStartPercent = percent.coerceAtLeast(0)
            com.safewatch.app.data.FilterLog.add("copy: $step")
        }
        if (!newStep && percent == toldPercent && now - toldAt < 500) return
        if (!newStep && percent != toldPercent && now - toldAt < 500 && percent in 1..99) return
        toldAt = now
        toldPercent = percent
        val shown = detail.ifEmpty { timeLeft(percent, now) }
        tell(step, if (percent < 0) -1 else shareFrom + (shareTo - shareFrom) * percent.coerceIn(0, 100) / 100, shown)
    }

    /** "about 4 min left" for this step, once it has run long enough to tell. */
    private fun timeLeft(percent: Int, now: Long): String {
        val moved = percent - stepStartPercent
        val spent = now - stepStartedAt
        if (percent !in 1..99 || moved <= 0 || spent < 8_000) return ""
        return "about " + duration(spent * (100 - percent) / moved) + " left"
    }

    /** How fast something is going, over the last few seconds, so a pause shows at once. */
    private inner class Speed {
        private val marks = ArrayDeque<Pair<Long, Long>>()
        private var total = 0L

        fun add(amount: Long) {
            val now = SystemClock.elapsedRealtime()
            total += amount
            marks.addLast(now to total)
            while (marks.size > 2 && now - marks.first().first > 4000) marks.removeFirst()
        }

        /** Units a second, or -1 before there is enough to tell. */
        fun perSecond(): Long {
            if (marks.size < 2) return -1
            val (t0, n0) = marks.first()
            val (t1, n1) = marks.last()
            val dt = SystemClock.elapsedRealtime() - t0
            if (t1 - t0 < 700 || dt <= 0) return -1
            return (n1 - n0) * 1000 / dt
        }

        /** " · " and the speed as [show] writes it, or nothing yet. */
        fun text(show: (Long) -> String): String = perSecond().let { if (it < 0) "" else " · " + show(it) }

        /** " · about 3 min left" for [remaining] more units at this speed. */
        fun left(remaining: Long): String {
            val rate = perSecond()
            if (rate <= 0 || remaining <= 0) return ""
            return " · about " + duration(remaining * 1000 / rate) + " left"
        }
    }

    private fun timeLeftOf(percent: Int, spentMs: Long): String =
        if (percent !in 1..99 || spentMs < 8000) "" else "about " + duration(spentMs * (100 - percent) / percent) + " left"

    /** 5 s, 4 min, 1 h 12 min. */
    private fun duration(ms: Long): String {
        val s = ms / 1000
        return when {
            s < 60 -> "${maxOf(1, s)} s"
            s < 3600 -> "${(s + 30) / 60} min"
            else -> "${s / 3600} h ${(s % 3600 + 30) / 60} min"
        }
    }

    private fun size(bytes: Long): String = when {
        bytes >= 1L shl 30 -> String.format(java.util.Locale.US, "%.2f GB", bytes / (1024.0 * 1024 * 1024))
        bytes >= 1L shl 20 -> String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024))
        else -> "${bytes / 1024} KB"
    }

    private fun count(n: Long): String = String.format(java.util.Locale.US, "%,d", n)

    /** What the nudity detector's levels mean, in the list of what was taken out. */
    private fun nudityName(level: Int) = when (level) {
        3 -> "Explicit nudity"
        2 -> "Nudity"
        else -> "Partial nudity or underwear"
    }

    /**
     * Runs every step. Call off the main thread. Returns the copy, or throws with a reason a person can read. A
     * Superclean stops short of writing the copy when the viewer reviews first: it returns a [Draft] instead, and
     * [finish] writes the copy once the viewer is happy with it. [replaces] is a copy the new one takes the place of.
     */
    fun make(source: CleanSource, replaces: String? = null): Made {
        val work = File(context.cacheDir, "clean-work").apply { mkdirs() }
        Downloader.clearOld(context)
        work.listFiles()?.forEach { it.delete() }
        val superclean = source.superclean.isNotEmpty() && Prefs.claudeKey(context).isNotEmpty()
        // A one-tap Superclean looks up the title's Parents Guide while the video downloads.
        val asked = if (source.superclean.isNotEmpty()) Superclean.Wishes.fromJson(source.superclean) else null
        val guide = if (superclean && asked?.autoGuide == true) java.util.concurrent.FutureTask {
            try { SupercleanRun.lookUpGuide(context, source.title, source.referrer) to null } catch (e: Exception) { null to (e.message ?: "it could not be reached") }
        }.also { Thread(it).start() } else null
        share(0, if (superclean) 25 else 35)
        val input = fetch(source, File(work, "original"))
        check()
        val durationMs = durationOf(input)
        if (durationMs <= 0) throw IOException("This file does not look like a video the phone can read")

        val settings = Prefs.settings(context)
        // A new Superclean replaces what an earlier one found, since the family may have chosen differently.
        val tags = ArrayList(TagStore.load(context, source.key).filter { source.superclean.isEmpty() || it.source != Tag.SOURCE_CLAUDE })
        val notes = ArrayList<String>()

        // What each removal is, for the list the viewer can read before watching.
        val removals = ArrayList<com.safewatch.core.Removal>()

        // Cursing, from the captions.
        val cues = source.captions.flatMap { readCaptions(it) }
        if (settings.language != Strictness.OFF) {
            if (cues.isEmpty()) notes += "no captions were found, so cursing could not be muted"
            else {
                val matcher = ProfanityMatcher(settings)
                tags += CueTagger.tagsFor(cues, matcher)
                for (cue in cues) for (m in matcher.find(cue.text)) {
                    removals += com.safewatch.core.Removal(cue.startMs, cue.endMs, com.safewatch.core.Removal.Kind.WORD,
                        cue.text.substring(m.start, m.end), cue.text, "captions")
                }
            }
        }
        check()

        // Nudity, from checking the pictures, unless this video was checked before.
        if (settings.nudity != Strictness.OFF && tags.none { it.source == Tag.SOURCE_SCAN }) {
            share(if (superclean) 25 else 35, if (superclean) 35 else 55)
            scanStep = if (superclean) "Check 1 of 2: the phone looks for nudity (Claude checks what you picked next)" else "Checking the pictures for nudity"
            val found = scan(input, durationMs)
            if (found == null) notes += "nudity detection is not set up, so nothing was blurred"
            else {
                // In a Superclean, cleavage, swimwear and underwear (level 1) stay in unless the family chose
                // Revealing clothing; bare skin is still hidden.
                val partial = !superclean || asked?.remove?.contains("immodesty") == true
                tags += found.filter { partial || it.level >= 2 }
                removals += found.filter { partial || it.level >= 2 }.map { com.safewatch.core.Removal(it.startMs, it.endMs, com.safewatch.core.Removal.Kind.SCENE, nudityName(it.level), "", "the nudity detector") }
                val kept = TagStore.load(context, source.key).filter { it.source != Tag.SOURCE_SCAN }
                TagStore.save(context, source.key, source.title, kept + found) // the live player benefits too
            }
        } else if (settings.nudity != Strictness.OFF) {
            // Checked before: what that check found is used, held to the same rule and named in the list, as a new check's would be.
            val partial = !superclean || asked?.remove?.contains("immodesty") == true
            tags.removeAll { it.source == Tag.SOURCE_SCAN && !partial && it.level < 2 }
            removals += tags.filter { it.source == Tag.SOURCE_SCAN }.map {
                com.safewatch.core.Removal(it.startMs, it.endMs, com.safewatch.core.Removal.Kind.SCENE, nudityName(it.level), "", "the nudity detector")
            }
        }
        // Scenes marked by hand, named as such.
        removals += tags.filter { it.source == Tag.SOURCE_MANUAL && it.category != Category.LANGUAGE }.map {
            com.safewatch.core.Removal(it.startMs, it.endMs, com.safewatch.core.Removal.Kind.SCENE, "Marked by you", "", "you")
        }
        check()

        // A Superclean, if asked for: Claude looks at the pictures and reads the captions for what the family chose.
        if (source.superclean.isNotEmpty()) {
            if (Prefs.claudeKey(context).isEmpty()) {
                notes += "Superclean was skipped: there is no Claude key in Settings"
            } else {
                var wishes = asked ?: Superclean.Wishes(Superclean.DEFAULT)
                guide?.let { lookup ->
                    report("Superclean: reading the IMDb Parents Guide", 100)
                    val (found, failed) = lookup.get()
                    when {
                        found != null && !found.isEmpty -> {
                            val scenes = wishes.scenesFrom(found)
                            wishes = wishes.copy(guide = wishes.guide + scenes)
                            notes += "the IMDb Parents Guide" + (if (found.title.isNotEmpty()) " for ${found.title}" else "") +
                                " added ${scenes.size} ${if (scenes.size == 1) "scene" else "scenes"} to look for"
                        }
                        failed != null -> notes += "the Parents Guide could not be read ($failed)"
                        else -> notes += "no Parents Guide was found for this title"
                    }
                }
                share(35, 75)
                val found = SupercleanRun(context, settings, wishes, { step, percent, detail -> report(step, percent, detail) }, ::check).run(input, durationMs, cues)
                tags += found.tags
                removals += found.removals
                notes += found.note
                // Keep a running estimate of what has been spent on the key.
                val model = Prefs.claudeModel(context)
                var spent = SupercleanRun.costEstimate(durationMs, model)
                if (wishes.autoGuide || wishes.guide.isNotEmpty()) spent += if (model == com.safewatch.core.ClaudeApi.HAIKU) 0.01 else 0.10
                Prefs.addSupercleanSpent(context, Math.round(spent * 100))
                if (found.finished) {
                    // The phone's own player uses them too, next time this video plays.
                    val kept = TagStore.load(context, source.key).filter { it.source != Tag.SOURCE_CLAUDE }
                    TagStore.save(context, source.key, source.title, kept + found.tags)
                }
            }
        }
        check()

        val plan = CleanPlanner.plan(durationMs, tags, settings)
        if (superclean && Prefs.supercleanReview(context)) {
            // The viewer checks everything, moves what is not quite right and adds what was missed, then finalizes.
            val edits = com.safewatch.core.Review.edits(plan, removals)
            val draft = Draft.create(context, input, source, durationMs, notes, edits, replaces)
            com.safewatch.app.data.FilterLog.add("copy: ready for review, ${edits.size} things to check")
            work.listFiles()?.forEach { it.delete() }
            return Made(draft = draft)
        }
        val made = write(input, plan, com.safewatch.core.RemovalList.build(plan, removals), notes, source)
        work.listFiles()?.forEach { it.delete() }
        return Made(copy = made)
    }

    /** Writes the clean copy of a reviewed Superclean, as the viewer left it, and throws the draft away. */
    fun finish(draft: Draft): CleanCopyFile {
        val source = draft.source ?: CleanSource(draft.title, "", draft.video.absolutePath)
        val edits = draft.edits()
        val plan = com.safewatch.core.Review.plan(draft.durationMs, edits)
        com.safewatch.app.data.FilterLog.add("copy: finalizing ${draft.title}: ${plan.summary()}")
        share(0, 100)
        val made = write(draft.video, plan, com.safewatch.core.Review.removed(plan, edits), draft.notes + "reviewed by you", source)
        draft.replaces?.let { delete(File(it)) }
        draft.delete()
        return made
    }

    /** Writes the copy as [plan] says, with its cover, its list of what was taken out, and what it was made from. */
    private fun write(input: File, plan: CleanPlan, removed: List<com.safewatch.core.RemovedItem>, notes: List<String>, source: CleanSource): CleanCopyFile {
        val id = System.currentTimeMillis().toString()
        val output = File(folder(context), "$id.mp4")
        transform(input, output, plan)
        check()
        // A cover picture, taken a little way into the finished copy (or, failing that, from the original).
        val cover = File(folder(context), "$id.jpg")
        if (!makeThumb(output, cover)) makeThumb(input, cover)
        com.safewatch.app.data.FilterLog.add("copy: cover picture " + if (cover.exists()) "made (${cover.length() / 1024} KB)" else "not made")
        val summary = (listOf(plan.summary()) + notes).joinToString("; ")
        try {
            File(folder(context), "$id.removed.json").writeText(com.safewatch.core.RemovalList.toJson(removed))
        } catch (e: Exception) {
            com.safewatch.app.data.FilterLog.add("copy: the list of what was taken out could not be saved: ${e.message}")
        }
        File(folder(context), "$id.json").writeText(JSONObject()
            .put("title", source.title).put("summary", summary).put("madeAt", System.currentTimeMillis())
            .put("durationMs", plan.keep.sumOf { it.last - it.first }).put("key", source.key).put("source", source.toJson()).toString())
        val made = CleanCopyFile(output, source.title, summary, System.currentTimeMillis(), plan.durationMs)
        if (Prefs.saveToGallery(context) && Gallery.supported) {
            share(97, 100)
            report("Saving to your Gallery", -1)
            val where = toGallery(context, made)
            com.safewatch.app.data.FilterLog.add("copy: " + if (where != null) "saved to the Gallery" else "could not be saved to the Gallery")
        }
        return made
    }

    private fun check() {
        if (cancelled) throw IOException("Stopped")
    }

    // ---- Getting the file ----

    private fun fetch(source: CleanSource, into: File): File {
        val address = source.address
        if (source.stream.isNotEmpty()) return fetchStream(source, into)
        if (address.startsWith("content:") || address.startsWith("file:")) {
            report("Copying the video", 0)
            val total = try { context.contentResolver.openFileDescriptor(Uri.parse(address), "r")?.use { it.statSize } ?: -1L } catch (e: Exception) { -1L }
            val speed = Speed()
            var done = 0L
            context.contentResolver.openInputStream(Uri.parse(address))!!.use { input ->
                into.outputStream().use { out ->
                    val buffer = ByteArray(256 * 1024)
                    while (true) {
                        check()
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        done += n
                        speed.add(n.toLong())
                        report("Copying the video", if (total > 0) (done * 100 / total).toInt() else -1,
                            (if (total > 0) "${size(done)} of ${size(total)}" else size(done)) + speed.text { "${size(it)}/s" })
                    }
                }
            }
            return into
        }
        // From the web: tried again when the connection drops, carrying on from where it got to.
        val download = downloader(source)
        val stream = download.wholeFile(into)
        if (stream != null) return fetchStream(source.copy(address = stream.first, stream = stream.second), into)
        download.finished()
        return into
    }

    private fun downloader(source: CleanSource) = Downloader(context, source, { cancelled }, ::report, ::size, ::duration)

    // ---- Getting a stream that comes in pieces ----

    /**
     * Saves a website's stream as one file. The manifest is read first, and the stream is refused if its pieces
     * are encrypted or it is live. An HLS stream's pieces are then saved one by one (see [Downloader]), each tried
     * again if it fails, and joined into one ordinary video from the phone's own storage. A DASH stream is read by
     * the player engine, which is told to keep trying through a slow or dropped connection.
     */
    private fun fetchStream(source: CleanSource, into: File): File {
        report("Checking the stream", -1)
        val download = downloader(source)
        val manifest = download.text(source.address)
        val kind = StreamInfo.kindOf(manifest) ?: throw IOException("The video's list of pieces could not be read")
        val output = File(into.parentFile, into.name + ".mp4")
        val from = shareFrom
        val to = shareTo
        if (kind == StreamInfo.Kind.HLS) {
            share(from, from + (to - from) * 85 / 100)
            val local = download.hls(source.address, manifest)
            check()
            share(from + (to - from) * 85 / 100, to)
            val item = MediaItem.Builder().setUri(Uri.fromFile(local)).setMimeType(MimeTypes.APPLICATION_M3U8).build()
            export(Composition.Builder(EditedMediaItemSequence(listOf(EditedMediaItem.Builder(item).build()))).build(),
                output, "Joining the pieces", null)
            share(from, to)
            download.finished()
            return output
        }

        StreamInfo.refusal(manifest)?.let { throw IOException(it) }
        check()
        val item = MediaItem.Builder().setUri(source.address).setMimeType(MimeTypes.APPLICATION_MPD).build()
        var attempt = 0
        while (true) {
            try {
                export(Composition.Builder(EditedMediaItemSequence(listOf(EditedMediaItem.Builder(item).build()))).build(),
                    output, "Downloading the stream", loaderFor(source))
                return output
            } catch (e: IOException) {
                attempt++
                if (e.message == "Stopped" || attempt >= 3) throw e
                com.safewatch.app.data.FilterLog.add("copy: the stream download failed (${e.message}); starting it again, try ${attempt + 1} of 3")
                report("Downloading the stream", -1, "The connection dropped. Starting again (try ${attempt + 1} of 3).")
                Thread.sleep(5_000L * attempt)
            }
        }
    }

    /** Reads a stream's pieces the way the browser would: its cookies, and the headers the site's player sent. */
    private fun loaderFor(source: CleanSource): AssetLoader.Factory {
        val headers = source.requestHeaders(script = true)
        val http = DefaultHttpDataSource.Factory()
            .setUserAgent(source.userAgent)
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(30_000)
            .setDefaultRequestProperties(headers)
        val withCookies = ResolvingDataSource.Factory(http) { spec ->
            val cookie = try { CookieManager.getInstance().getCookie(spec.uri.toString()) } catch (e: Exception) { null }
            if (cookie.isNullOrEmpty()) spec else spec.withAdditionalHeaders(mapOf("Cookie" to cookie))
        }
        // Each piece is tried many times before the download gives up on it.
        return ExoPlayerAssetLoader.Factory(context, DefaultDecoderFactory.Builder(context).build(), Clock.DEFAULT,
            DefaultMediaSourceFactory(withCookies).setLoadErrorHandlingPolicy(androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy(15)))
    }

    private fun durationOf(file: File): Long {
        val r = MediaMetadataRetriever()
        return try {
            r.setDataSource(file.absolutePath)
            r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0
        } catch (e: Exception) {
            0
        } finally {
            try { r.release() } catch (e: Exception) { /* already released */ }
        }
    }

    private fun readCaptions(address: String): List<com.safewatch.core.Cue> = Companion.readCaptions(address)

    // ---- Finding nudity ----

    /**
     * What the phone's own nudity check is called while it runs. In a Superclean it says that Claude's check of
     * everything else chosen comes after it, so it does not look as if only nudity is being taken out.
     */
    private var scanStep = "Checking the pictures for nudity"

    /** Checks a picture every second or so through the whole video. Null when detection is not set up. */
    private fun scan(file: File, durationMs: Long): List<Tag>? {
        val detector = NudityDetector.open(context) ?: return null
        val step = if (durationMs < 20 * 60_000) 500L else 1000L
        // "Test the blur" counts faces, which are smaller than bodies, so it looks at larger pictures.
        val testing = Prefs.testingBlur(context)
        val size = if (testing) 640 else 320
        val samples = ArrayList<Pair<Long, Int>>()
        val retriever = MediaMetadataRetriever()
        try {
            retriever.setDataSource(file.absolutePath)
            var t = 0L
            val speed = Speed()
            val pictures = (durationMs + step - 1) / step
            var looked = 0L
            while (t < durationMs) {
                check()
                val frame: Bitmap? = try {
                    retriever.getScaledFrameAtTime(t * 1000, MediaMetadataRetriever.OPTION_CLOSEST, size, size)
                } catch (e: Exception) { null }
                if (frame != null) samples += t to (try { detector.maxLevel(frame, testing) } catch (e: Exception) { 0 })
                looked++
                speed.add(1)
                report(scanStep, (t * 100 / durationMs).toInt(),
                    "Picture ${count(looked)} of ${count(pictures)}" + speed.text { "${it} a second" } + speed.left(pictures - looked))
                t += step
            }
        } finally {
            try { retriever.release() } catch (e: Exception) { /* already released */ }
            detector.close()
        }
        return Ranges.fromSamples(samples, step, Category.NUDITY, Action.BLUR)
    }

    // ---- Writing the clean copy ----

    /** The picture's bitrate for the copy: at least what the original had, and plenty for its size, so it looks as good on a big TV. */
    private var bitrate = 0

    private fun bitrateFor(file: File): Int {
        val r = MediaMetadataRetriever()
        return try {
            r.setDataSource(file.absolutePath)
            val w = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
            val h = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
            val original = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toIntOrNull() ?: 0
            if (w <= 0 || h <= 0) 0 else maxOf((w.toLong() * h * 30 / 5).toInt(), original).coerceIn(4_000_000, 50_000_000)
        } catch (e: Exception) {
            0
        } finally {
            try { r.release() } catch (e: Exception) { /* already released */ }
        }
    }

    private fun transform(input: File, output: File, plan: CleanPlan) {
        bitrate = bitrateFor(input)
        if (plan.keep.sumOf { it.last - it.first } < 1000) {
            throw IOException("Everything in this video would be cut out, so there is no copy to make. Try Blur instead of Cut out.")
        }
        // Every video is first written once as an ordinary MP4, whatever it came as, so the cuts, blurs and mutes are
        // always made from a file that can be jumped about in (some downloads have no index for that).
        val plain = File(input.parentFile, "plain.mp4")
        val ready = shareTo
        share(ready, ready + (100 - ready) / 2)
        export(Composition.Builder(EditedMediaItemSequence(listOf(EditedMediaItem.Builder(MediaItem.fromUri(Uri.fromFile(input))).build())))
            .build(), plain, "Getting the video ready", null)
        check()
        transformPieces(plain, output, plan)
    }

    private fun transformPieces(input: File, output: File, plan: CleanPlan) {
        share(shareTo, 100)
        report("Making the clean copy", 0)
        val pieces = plan.keep.map { piece ->
            val clipped = piece.first > 0 || piece.last < plan.durationMs
            val item = MediaItem.Builder().setUri(Uri.fromFile(input)).apply {
                if (clipped) setClippingConfiguration(MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(piece.first).setEndPositionMs(piece.last).build())
            }.build()
            val video = if (plan.blur.isEmpty()) emptyList() else listOf(StretchBlur(plan, piece.first))
            val audio = if (plan.mute.isEmpty()) emptyList() else listOf(SilenceProcessor(plan, piece.first))
            EditedMediaItem.Builder(item).setEffects(Effects(audio, video)).build()
        }
        export(Composition.Builder(EditedMediaItemSequence(pieces)).build(), output, "Making the clean copy", null, plan.keep.sumOf { it.last - it.first })
    }

    /** Writes [composition] to [output] as an MP4 any TV plays, reporting progress as [step]. */
    private fun export(composition: Composition, output: File, step: String, loader: AssetLoader.Factory?, mediaMs: Long = 0) {
        report(step, 0)
        val writeStartedAt = SystemClock.elapsedRealtime()
        val done = CountDownLatch(1)
        val failure = AtomicReference<Exception?>(null)
        val main = Handler(Looper.getMainLooper())
        var transformer: Transformer? = null
        main.post {
            try {
                val t = Transformer.Builder(context)
                    .setVideoMimeType(MimeTypes.VIDEO_H264) // plays on every TV
                    .setAudioMimeType(MimeTypes.AUDIO_AAC)
                    .apply {
                        if (bitrate > 0) setEncoderFactory(androidx.media3.transformer.DefaultEncoderFactory.Builder(context)
                            .setRequestedVideoEncoderSettings(androidx.media3.transformer.VideoEncoderSettings.Builder().setBitrate(bitrate).build())
                            .setEnableFallback(true).build())
                    }
                    // Reading off the internet, a slow moment is not a failure: wait up to two minutes for the next piece.
                    .apply { if (loader != null) setAssetLoaderFactory(loader).setMaxDelayBetweenMuxerSamplesMs(120_000) }
                    .addListener(object : Transformer.Listener {
                        override fun onCompleted(composition: Composition, exportResult: ExportResult) = done.countDown()
                        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                            failure.set(exportException)
                            done.countDown()
                        }
                    })
                    .build()
                transformer = t
                t.start(composition, output.absolutePath)
                val holder = ProgressHolder()
                val poll = object : Runnable {
                    override fun run() {
                        if (done.count == 0L) return
                        if (cancelled) {
                            t.cancel()
                            failure.set(IOException("Stopped"))
                            done.countDown()
                            return
                        }
                        if (t.getProgress(holder) == Transformer.PROGRESS_STATE_AVAILABLE) {
                            // How fast the video is being written, against how long it plays.
                            val spent = SystemClock.elapsedRealtime() - writeStartedAt
                            val pace = if (mediaMs > 0 && holder.progress > 0 && spent > 3000) mediaMs * holder.progress / 100.0 / spent else 0.0
                            report(step, holder.progress, (if (pace > 0) String.format(java.util.Locale.US, "%.1f× as fast as it plays", pace) else "")
                                .let { p -> val left = timeLeftOf(holder.progress, spent); if (left.isEmpty()) p else if (p.isEmpty()) left else "$p · $left" })
                        }
                        main.postDelayed(this, 1000)
                    }
                }
                main.postDelayed(poll, 1000)
            } catch (e: Exception) {
                failure.set(e)
                done.countDown()
            }
        }
        done.await()
        failure.get()?.let {
            output.delete()
            if (it.message != "Stopped") android.util.Log.i("SafeWatch", "$step failed", it)
            val why = generateSequence(it as Throwable) { e -> e.cause }.drop(1).mapNotNull { e -> e.message }.lastOrNull()
            throw IOException(if (it.message == "Stopped") "Stopped" else "$step failed: ${it.message}" + (why?.let { w -> " ($w)" } ?: ""))
        }
    }

    companion object {
        /** The caption lines in a caption file, from the web (signed in as the browser is) or the phone. */
        fun readCaptions(address: String): List<com.safewatch.core.Cue> {
            val text = try {
                if (address.startsWith("http")) {
                    val c = URL(address).openConnection() as HttpURLConnection
                    c.connectTimeout = 10_000
                    c.readTimeout = 20_000
                    c.setRequestProperty("User-Agent", AGENT)
                    CookieManager.getInstance().getCookie(address)?.let { c.setRequestProperty("Cookie", it) }
                    try { c.inputStream.bufferedReader().use { it.readText() } } finally { c.disconnect() }
                } else {
                    File(address.removePrefix("file://")).readText()
                }
            } catch (e: Exception) {
                return emptyList()
            }
            return if (CaptionFormats.recognises(text)) try { CaptionFormats.parse(text) } catch (e: Throwable) { emptyList() } else emptyList()
        }

        const val AGENT = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"

        fun folder(context: Context): File = File(context.filesDir, "clean").apply { mkdirs() }

        /** Every clean copy made so far, newest first. */
        fun all(context: Context): List<CleanCopyFile> = folder(context).listFiles { f -> f.name.endsWith(".json") }.orEmpty().mapNotNull { meta ->
            val video = File(meta.parentFile, meta.name.removeSuffix(".json") + ".mp4")
            if (!video.exists()) return@mapNotNull null
            try {
                val o = JSONObject(meta.readText())
                CleanCopyFile(video, o.optString("title", "Video"), o.optString("summary"), o.optLong("madeAt"), o.optLong("durationMs"),
                    o.optString("source").takeIf { it.isNotEmpty() }?.let { try { CleanSource.fromJson(it) } catch (e: Exception) { null } })
            } catch (e: Exception) { null }
        }.sortedByDescending { it.madeAt }

        /**
         * Takes a frame from [video] and writes it as a cover picture. Several places are tried, and the
         * brightest is kept, so the cover is not a black fade or a blurred scene. Returns whether it worked.
         */
        fun makeThumb(video: File, into: File): Boolean {
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(video.absolutePath)
                val length = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
                val places = (if (length > 0) listOf(minOf(20_000L, length / 3), length / 4, length / 2, length / 8, length * 2 / 3) else listOf(0L))
                    .map { it.coerceIn(0, maxOf(0, length - 500)) }.distinct()
                var best: android.graphics.Bitmap? = null
                var bestLight = -1
                for (at in places) {
                    val frame = grab(r, at * 1000) ?: continue
                    val light = brightness(frame)
                    if (light > bestLight) { best?.recycle(); best = frame; bestLight = light } else frame.recycle()
                    if (light >= 60) break // bright enough: no need to look further
                }
                val picture = best ?: r.embeddedPicture?.let { android.graphics.BitmapFactory.decodeByteArray(it, 0, it.size) } ?: return false
                val part = File(into.parentFile, into.name + ".part")
                part.outputStream().use { picture.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, it) }
                picture.recycle()
                return part.length() > 0 && part.renameTo(into)
            } catch (e: Throwable) {
                return false
            } finally {
                try { r.release() } catch (e: Exception) { /* already released */ }
            }
        }

        /** One frame near [atUs], at most 640 wide. Phones differ in which way of asking works, so each is tried in turn. */
        private fun grab(r: MediaMetadataRetriever, atUs: Long): android.graphics.Bitmap? {
            val frame = try { r.getScaledFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 640, 360) } catch (e: Throwable) { null }
                ?: try { r.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST_SYNC) } catch (e: Throwable) { null }
                ?: try { r.getFrameAtTime(atUs, MediaMetadataRetriever.OPTION_CLOSEST) } catch (e: Throwable) { null }
                ?: try { r.frameAtTime } catch (e: Throwable) { null }
                ?: return null
            if (frame.width <= 640) return frame
            val scaled = android.graphics.Bitmap.createScaledBitmap(frame, 640, maxOf(1, 640 * frame.height / frame.width), true)
            if (scaled !== frame) frame.recycle()
            return scaled
        }

        /** How light a picture is, 0 (black) to 255 (white), from a spread of points across it. */
        private fun brightness(b: android.graphics.Bitmap): Int {
            var sum = 0L
            var n = 0
            for (y in 1..8) for (x in 1..12) {
                val c = b.getPixel(x * (b.width - 1) / 13, y * (b.height - 1) / 9)
                sum += (299 * android.graphics.Color.red(c) + 587 * android.graphics.Color.green(c) + 114 * android.graphics.Color.blue(c)) / 1000
                n++
            }
            return (sum / n).toInt()
        }

        private val coverTried = java.util.Collections.synchronizedSet(HashSet<String>())

        /**
         * Makes the cover pictures that are missing (copies made before covers, or whose cover failed), in the
         * background, then calls [done] on the main thread if any were made. Each copy is tried once per run of the app.
         */
        fun makeMissingThumbs(context: Context, copies: List<CleanCopyFile>, done: () -> Unit) {
            val missing = copies.filter { it.thumb == null && coverTried.add(it.file.absolutePath) }
            if (missing.isEmpty()) return
            Thread {
                var made = 0
                for (copy in missing) {
                    if (makeThumb(copy.file, File(copy.file.parentFile, copy.file.nameWithoutExtension + ".jpg"))) made++
                }
                if (made > 0) android.os.Handler(android.os.Looper.getMainLooper()).post(done)
            }.start()
        }

        fun delete(copy: CleanCopyFile) = delete(copy.file)

        /** Puts [copy] in the phone's Gallery and remembers where. Call off the main thread: a movie takes a little while. */
        fun toGallery(context: Context, copy: CleanCopyFile): String? {
            val uri = Gallery.save(context, copy.file, copy.title)?.toString() ?: return null
            val meta = File(copy.file.parentFile, copy.file.nameWithoutExtension + ".json")
            try { meta.writeText(JSONObject(meta.readText()).put("gallery", uri).toString()) } catch (e: Exception) { /* still in the Gallery */ }
            return uri
        }

        fun delete(video: File) {
            video.delete()
            val base = video.name.removeSuffix(".mp4")
            File(video.parentFile, "$base.json").delete()
            File(video.parentFile, "$base.removed.json").delete()
            File(video.parentFile, "$base.jpg").delete()
        }

        /** Clean copies are kept for as long as Settings says (a week by default), then deleted to save space. */
        fun deleteOld(context: Context) {
            val days = Prefs.keepCopiesDays(context)
            if (days > 0) {
                val cutoff = System.currentTimeMillis() - days * 24L * 60 * 60_000L
                folder(context).listFiles { f -> f.name.endsWith(".mp4") }.orEmpty().filter { it.lastModified() < cutoff }.forEach { delete(it) }
            }
            // Half-finished work is always cleared after a day.
            val dayAgo = System.currentTimeMillis() - 24 * 60 * 60_000L
            File(context.cacheDir, "clean-work").listFiles().orEmpty().filter { it.lastModified() < dayAgo }.forEach { it.delete() }
        }
    }
}
