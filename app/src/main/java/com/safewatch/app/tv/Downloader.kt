package com.safewatch.app.tv

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.webkit.CookieManager
import com.safewatch.app.data.FilterLog
import com.safewatch.core.HlsLocal
import com.safewatch.core.StreamInfo
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Downloads videos so that a dropped connection, a slow server or a phone that loses signal for a while does
 * not end the download:
 *
 * - Every request is tried again when it fails, waiting a little longer each time (up to 10 tries).
 * - While the phone has no internet at all, it waits for it to come back (up to 20 minutes) without using up tries.
 * - A whole video file carries on from where it stopped, rather than starting over.
 * - A stream is saved piece by piece, four at a time; a piece that fails is fetched again on its own.
 * - When a stream's addresses run out (sites often make them last only a while), the list of pieces is read again
 *   for fresh ones.
 * - What has been saved is kept for two days, so Try again after a failure carries on from there too.
 *
 * Only what the site's own player is given is downloaded, exactly as the browser would ask for it.
 */
class Downloader(
    private val context: Context,
    private val source: CleanSource,
    private val cancelled: () -> Boolean,
    private val report: (step: String, percent: Int, detail: String) -> Unit,
    private val size: (Long) -> String,
    private val duration: (Long) -> String,
) {
    /** Where this video's saved parts are kept between tries. */
    val parts: File = File(partsRoot(context), hash(source.key.ifEmpty { source.address })).apply { mkdirs() }

    private val tries = 10
    private val waitsMs = longArrayOf(1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000, 45_000, 60_000, 60_000)

    private class Refused(message: String, val code: Int) : IOException(message)

    private val telling = Any()

    /** Pieces are saved on several threads at once; what is said about them goes out one at a time. */
    private fun say(step: String, percent: Int, detail: String) = synchronized(telling) { report(step, percent, detail) }

    private fun check() {
        if (cancelled()) throw IOException("Stopped")
    }

    // ---- Waiting ----

    private fun online(): Boolean = try {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    } catch (e: Exception) { true }

    /** Waits while the phone has no internet, saying so. Returns false if it does not come back in 20 minutes. */
    private fun waitForInternet(step: String, percent: Int): Boolean {
        if (online()) return true
        FilterLog.add("copy: no internet; waiting for it to come back")
        val since = SystemClock.elapsedRealtime()
        while (!online()) {
            check()
            val gone = SystemClock.elapsedRealtime() - since
            if (gone > 20 * 60_000) return false
            say(step, percent, "No internet. Waiting for it to come back (${duration(gone)} so far). Nothing is lost.")
            Thread.sleep(2_000)
        }
        FilterLog.add("copy: the internet is back; carrying on")
        return true
    }

    /** Waits [ms] before another try, counting down where the viewer can see it. */
    private fun pause(step: String, percent: Int, ms: Long, why: String, attempt: Int) {
        val until = SystemClock.elapsedRealtime() + ms
        while (true) {
            check()
            val left = until - SystemClock.elapsedRealtime()
            if (left <= 0) break
            say(step, percent, "$why Trying again in ${(left + 999) / 1000} s (try ${attempt + 1} of $tries).")
            Thread.sleep(minOf(left, 500L))
        }
    }

    /**
     * Runs [action] until it works: tried again after a wait when it fails, without counting time with no internet.
     * A refusal that will not change (not found, not allowed) is tried only a few times.
     */
    private fun <T> persist(step: String, percent: () -> Int, what: String, action: () -> T): T {
        var attempt = 0
        while (true) {
            check()
            try {
                return action()
            } catch (e: IOException) {
                if (e.message == "Stopped" || cancelled()) throw IOException("Stopped")
                if (!online()) {
                    if (!waitForInternet(step, percent())) throw IOException("The phone had no internet for 20 minutes, so the download stopped. Tap Try again to carry on from where it got to.")
                    continue
                }
                val code = (e as? Refused)?.code ?: 0
                val lasting = code == 401 || code == 404 || code == 410 || code == 451
                attempt++
                if (attempt >= tries || (lasting && attempt >= 3)) throw e
                FilterLog.add("copy: $what failed (${e.message}); try ${attempt + 1} of $tries")
                pause(step, percent(), waitsMs[(attempt - 1).coerceIn(0, waitsMs.size - 1)],
                    if (code > 0) "The site answered $code." else "The connection dropped.", attempt)
            }
        }
    }

    // ---- Asking the site ----

    private fun open(address: String, script: Boolean, from: Long = 0, length: Long = -1): HttpURLConnection {
        var url = address
        repeat(8) {
            val c = URL(url).openConnection() as HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = 20_000
            c.readTimeout = 30_000
            for ((k, v) in source.requestHeaders(script)) c.setRequestProperty(k, v)
            try { CookieManager.getInstance().getCookie(url)?.let { c.setRequestProperty("Cookie", it) } } catch (e: Exception) { /* no cookies */ }
            if (from > 0 || length >= 0) c.setRequestProperty("Range", "bytes=$from-" + if (length >= 0) "${from + length - 1}" else "")
            val code = c.responseCode
            if (code in 300..399) {
                val next = c.getHeaderField("Location")
                c.disconnect()
                url = URL(URL(url), next ?: throw IOException("The site sent the download nowhere")).toString()
                return@repeat
            }
            if (code !in 200..299) {
                c.disconnect()
                throw Refused("The site refused the download ($code)", code)
            }
            return c
        }
        throw IOException("The download was sent elsewhere too many times")
    }

    fun text(address: String): String = persist("Checking the stream", { -1 }, "reading the list of pieces") {
        val c = open(address, script = true)
        try { c.inputStream.bufferedReader().use { it.readText() } } finally { c.disconnect() }
    }

    // ---- A whole video file ----

    /**
     * Downloads a whole file to [into], carrying on from what an earlier try saved. Returns null when the address
     * turns out to be a stream's list of pieces instead, with its kind, so the caller can save it as a stream.
     */
    fun wholeFile(into: File): Pair<String, String>? {
        val partial = File(parts, "whole.part")
        val meta = File(parts, "whole.txt")
        var total = meta.takeIf { it.exists() }?.readText()?.trim()?.toLongOrNull() ?: -1L
        val speed = Speed()
        var stream: Pair<String, String>? = null
        val step = "Downloading"
        fun percent() = if (total > 0) (partial.length() * 100 / total).toInt() else -1
        persist(step, ::percent, "the download") {
            val have = partial.length()
            if (total > 0 && have >= total) return@persist
            val c = try { open(source.address, script = false, from = have) } catch (e: Refused) {
                // Asked to carry on past the end: all of it had already come.
                if (e.code == 416 && have > 0) { total = have; return@persist } else throw e
            }
            try {
                val type = c.contentType.orEmpty().lowercase()
                if (type.contains("mpegurl") || type.contains("dash+xml")) {
                    stream = c.url.toString() to (if (type.contains("dash")) CleanSource.DASH else CleanSource.HLS)
                    return@persist
                }
                if (type.startsWith("text/")) throw Refused("The link leads to a page, not a video file", 0)
                val resumed = c.responseCode == 206
                if (!resumed && have > 0) {
                    FilterLog.add("copy: the site would not carry on part way, so the download starts over")
                    partial.delete()
                }
                val range = c.getHeaderField("Content-Range")
                val whole = range?.substringAfter('/')?.toLongOrNull()
                    ?: if (!resumed) c.contentLengthLong else -1L
                if (whole > 0) { total = whole; meta.writeText(whole.toString()) }
                if (have > 0 && resumed) FilterLog.add("copy: carrying on from ${size(have)}")
                RandomAccessFile(partial, "rw").use { out ->
                    out.seek(if (resumed) have else 0)
                    if (!resumed) out.setLength(0)
                    c.inputStream.use { input ->
                        val buffer = ByteArray(256 * 1024)
                        while (true) {
                            check()
                            val n = input.read(buffer)
                            if (n < 0) break
                            out.write(buffer, 0, n)
                            speed.add(n.toLong())
                            val done = out.filePointer
                            say(step, if (total > 0) (done * 100 / total).toInt() else -1,
                                (if (total > 0) "${size(done)} of ${size(total)}" else size(done)) +
                                    speed.text { "${size(it)}/s" } + if (total > 0) speed.left(total - done) else "")
                        }
                    }
                }
                // Ended before the whole file came: the next try carries on from here.
                if (total > 0 && partial.length() < total) throw IOException("the connection ended at ${size(partial.length())} of ${size(total)}")
            } finally {
                c.disconnect()
            }
        }
        stream?.let { return it }
        if (!partial.renameTo(into)) { partial.copyTo(into, overwrite = true); partial.delete() }
        return null
    }

    // ---- A stream in pieces ----

    /**
     * Saves an HLS stream's pieces and returns a playlist on the phone naming them, ready to be joined into one
     * video by the player engine without going back to the internet.
     */
    fun hls(address: String, manifest: String): File {
        val pick = if (StreamInfo.hlsIsMaster(manifest)) HlsLocal.pick(manifest) ?: throw IOException("The video's list of pieces could not be read") else null
        val videoAddress = pick?.let { URL(URL(address), it.video).toString() } ?: address
        val audioAddress = pick?.audio?.let { URL(URL(address), it).toString() }

        val tracks = ArrayList<Track>()
        tracks += Track("v", videoAddress, if (pick == null) manifest else text(videoAddress))
        if (audioAddress != null) tracks += Track("a", audioAddress, text(audioAddress))
        // Checked again here, on the very lists being saved: edenOS never saves an encrypted or live stream.
        StreamInfo.refusal(manifest, tracks.map { it.media })?.let { throw IOException(it) }
        tracks.forEach { StreamInfo.refusal(it.media)?.let { why -> throw IOException(why) } }

        // A different video, or a different list of pieces, from what an earlier try saved: start afresh.
        val plan = tracks.joinToString("\n") { "${it.prefix} ${it.local.pieces.size}" }
        val planFile = File(parts, "plan.txt")
        if (!planFile.exists() || planFile.readText() != plan) {
            parts.listFiles()?.forEach { it.delete() }
            planFile.writeText(plan)
        }

        val all = tracks.flatMap { t -> t.local.pieces.map { t to it } }
        val total = all.size
        val done = AtomicInteger(all.count { (_, p) -> File(parts, p.name).exists() })
        if (done.get() > 0) FilterLog.add("copy: ${done.get()} of $total pieces were saved by an earlier try")
        val bytes = AtomicLong(0)
        val speed = Speed()
        val step = "Downloading the stream"
        fun percent() = done.get() * 100 / maxOf(1, total)
        fun tell() {
            val n = done.get()
            say(step, percent(), "Piece ${"%,d".format(n)} of ${"%,d".format(total)} · ${size(bytes.get())}" +
                speed.text { "${size(it)}/s" } +
                speed.rate().let { r -> if (r <= 0 || n == 0) "" else " · about " + duration((total - n) * (bytes.get() / n) * 1000 / r) + " left" })
        }

        val pool = Executors.newFixedThreadPool(4)
        try {
            val jobs = ArrayList<Future<*>>()
            for ((track, piece) in all) {
                val file = File(parts, piece.name)
                if (file.exists()) continue
                jobs += pool.submit {
                    persist(step, ::percent, "piece ${piece.name}") {
                        check()
                        val got = savePiece(track, piece, file)
                        bytes.addAndGet(got)
                        speed.add(got)
                    }
                    done.incrementAndGet()
                    tell()
                }
            }
            for (job in jobs) {
                try { job.get() } catch (e: java.util.concurrent.ExecutionException) {
                    pool.shutdownNow()
                    throw (e.cause as? IOException) ?: IOException(e.cause?.message ?: "A piece could not be saved")
                }
            }
        } finally {
            pool.shutdownNow()
        }
        check()

        for (t in tracks) File(parts, "${t.prefix}.m3u8").writeText(t.local.playlist)
        if (pick == null) return File(parts, "v.m3u8")
        val master = File(parts, "master.m3u8")
        master.writeText(HlsLocal.localMaster(pick, "v.m3u8", if (audioAddress != null) "a.m3u8" else null))
        return master
    }

    /** One playlist being saved: the video, or the sound when it comes separately. */
    private inner class Track(val prefix: String, var address: String, var media: String) {
        @Volatile var local: HlsLocal.Local = HlsLocal.localize(media, prefix)
        private var refreshedAt = 0L

        /**
         * The site's addresses for the pieces have run out: reads the list again for fresh ones. Only accepted when it
         * lists the same pieces, so nothing is joined out of order.
         */
        @Synchronized fun refresh(): Boolean {
            val now = SystemClock.elapsedRealtime()
            if (now - refreshedAt < 30_000) return true // another piece has just done it
            refreshedAt = now
            return try {
                val fresh = text(address)
                if (StreamInfo.refusal(fresh) != null) return false
                val again = HlsLocal.localize(fresh, prefix)
                if (again.pieces.map { it.name } != local.pieces.map { it.name }) return false
                media = fresh
                local = again
                FilterLog.add("copy: got fresh addresses for the pieces")
                true
            } catch (e: IOException) { false }
        }
    }

    /** Saves one piece; it only gets its real name once all of it has come, so a half piece is never used. */
    private fun savePiece(track: Track, piece: HlsLocal.Piece, into: File): Long {
        var current = track.local.pieces.firstOrNull { it.name == piece.name } ?: piece
        val temp = File(into.parentFile, into.name + ".tmp")
        val c = try {
            open(URL(URL(track.address), current.uri).toString(), script = true, from = current.offset.takeIf { current.length >= 0 } ?: 0, length = current.length)
        } catch (e: Refused) {
            // 403 and 410 often mean the address has run out rather than that the piece is gone.
            if ((e.code == 403 || e.code == 410 || e.code == 401) && track.refresh()) {
                current = track.local.pieces.firstOrNull { it.name == piece.name } ?: throw e
                open(URL(URL(track.address), current.uri).toString(), script = true, from = current.offset.takeIf { current.length >= 0 } ?: 0, length = current.length)
            } else throw e
        }
        try {
            val expected = c.contentLengthLong
            var got = 0L
            temp.outputStream().use { out ->
                c.inputStream.use { input ->
                    val buffer = ByteArray(128 * 1024)
                    while (true) {
                        if (cancelled()) throw IOException("Stopped")
                        val n = input.read(buffer)
                        if (n < 0) break
                        // Asked for part of a file, but sent all of it: keep only the part.
                        out.write(buffer, 0, n)
                        got += n
                    }
                }
            }
            if (expected > 0 && got < expected) throw IOException("a piece ended early (${size(got)} of ${size(expected)})")
            if (got == 0L) throw IOException("a piece came empty")
            if (current.length >= 0 && c.responseCode == 200 && got > current.length) {
                // The site ignored the range and sent the whole file: cut out the part that was asked for.
                val part = ByteArray(current.length.toInt())
                RandomAccessFile(temp, "r").use { whole ->
                    whole.seek(current.offset)
                    whole.readFully(part)
                }
                temp.writeBytes(part)
                got = current.length
            }
            if (!temp.renameTo(into)) throw IOException("a piece could not be kept")
            return got
        } finally {
            c.disconnect()
            temp.delete()
        }
    }

    /** All of this video's saved parts are no longer needed. */
    fun finished() {
        parts.deleteRecursively()
    }

    /** How fast, over the last few seconds. */
    private inner class Speed {
        private val marks = ArrayDeque<Pair<Long, Long>>()
        private var total = 0L

        @Synchronized fun add(amount: Long) {
            val now = SystemClock.elapsedRealtime()
            total += amount
            marks.addLast(now to total)
            while (marks.size > 2 && now - marks.first().first > 6000) marks.removeFirst()
        }

        @Synchronized fun rate(): Long {
            if (marks.size < 2) return -1
            val (t0, n0) = marks.first()
            val (t1, n1) = marks.last()
            val dt = SystemClock.elapsedRealtime() - t0
            if (t1 - t0 < 700 || dt <= 0) return -1
            return (n1 - n0) * 1000 / dt
        }

        fun text(show: (Long) -> String): String = rate().let { if (it < 0) "" else " · " + show(it) }

        fun left(remaining: Long): String = rate().let { r -> if (r <= 0 || remaining <= 0) "" else " · about " + duration(remaining * 1000 / r) + " left" }
    }

    companion object {
        fun partsRoot(context: Context) = File(context.filesDir, "download-parts").apply { mkdirs() }

        /** Parts from downloads that were never finished, left more than two days: removed. */
        fun clearOld(context: Context) {
            val cutoff = System.currentTimeMillis() - 2 * 24 * 60 * 60_000L
            partsRoot(context).listFiles()?.forEach { dir ->
                val newest = dir.walkTopDown().maxOfOrNull { it.lastModified() } ?: 0
                if (newest < cutoff) dir.deleteRecursively()
            }
        }

        private fun hash(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray()).take(12).joinToString("") { "%02x".format(it) }
    }
}
