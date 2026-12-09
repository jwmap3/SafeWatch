package com.safewatch.app.browser

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import android.util.Log
import android.webkit.CookieManager
import com.safewatch.app.detect.NudityDetector
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * Checks the pictures on web pages for nudity, the way the browser checks a playing video's picture.
 *
 * The page script blurs each sizeable picture as it appears and asks about it here. Each one is fetched again
 * by the phone (with the page's cookies, so pictures behind a sign-in come too), made small, and shown to the
 * same detector the videos use. The answer is kept by address, so a picture seen on one page is not checked
 * again on the next. Pictures never leave the phone; the detector runs on it.
 *
 * Answers: "ok" to show the picture, "hide" to keep it blurred, "wait" while it is being checked.
 */
class PagePictures(
    private val detector: () -> NudityDetector?,
    /** Whether a picture with this level (1 swimwear, 2 bare, 3 explicit) is to be hidden under the viewer's settings. */
    private val hides: (Int) -> Boolean,
    private val agent: () -> String,
    private val note: (String) -> Unit,
) {
    /** Level found for each address: 0 to 3, or [UNREADABLE] for a picture that could not be fetched or read. */
    private val levels = object : LinkedHashMap<String, Int>(256, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Int>?) = size > 3000
    }
    private val asked = ConcurrentHashMap.newKeySet<String>()

    // Newest first: the pictures on screen now matter more than ones asked about a page ago.
    private val queue = LinkedBlockingDeque<Runnable>()
    private val workers = ThreadPoolExecutor(3, 3, 30, TimeUnit.SECONDS, queue).apply { allowCoreThreadTimeOut(true) }

    @Volatile var checked = 0
        private set
    @Volatile var hidden = 0
        private set

    /**
     * Given `[[key, address, page], ...]` from the page script, answers `{key: "ok" | "hide" | "wait"}`. The key is
     * normally the address itself; a picture the page made itself (a blob) comes with its pixels as a data address.
     */
    fun ask(list: String): String {
        val out = JSONObject()
        try {
            val given = JSONArray(list)
            for (i in 0 until given.length()) {
                val item = given.getJSONArray(i)
                val key = item.getString(0)
                val address = item.optString(1, key)
                val page = item.optString(2, "")
                val level = synchronized(levels) { levels[key] }
                when {
                    level == null -> { out.put(key, "wait"); check(key, address, page) }
                    level == UNREADABLE -> out.put(key, "ok")
                    else -> out.put(key, if (level > 0 && hides(level)) "hide" else "ok")
                }
            }
        } catch (e: Exception) {
            note("could not read the pictures the page asked about: $e")
        }
        return out.toString()
    }

    private fun check(key: String, address: String, page: String) {
        if (detector() == null) return // asked again once detection is ready
        if (!asked.add(key)) return
        // Far more waiting than can be checked soon: the oldest questions are dropped, and asked again if still on screen.
        while (queue.size > 60) (queue.pollLast() as? Check)?.let { asked.remove(it.key) }
        // Put at the front, so the newest question is taken next.
        queue.offerFirst(Check(key, address, page))
        workers.prestartAllCoreThreads()
    }

    private inner class Check(val key: String, val address: String, val page: String) : Runnable {
        override fun run() {
            val level = try { levelOf(address, page) } catch (e: Throwable) { UNREADABLE }
            synchronized(levels) { levels[key] = level }
            asked.remove(key)
            checked++
            if (level > 0 && hides(level)) {
                hidden++
                note("picture hidden (level $level): ${address.take(90)}")
            }
        }
    }

    private fun levelOf(address: String, page: String): Int {
        val det = detector() ?: return UNREADABLE
        val bytes = when {
            address.startsWith("data:") -> {
                val comma = address.indexOf(',')
                if (comma < 0 || !address.substring(0, comma).contains("base64")) return UNREADABLE
                Base64.decode(address.substring(comma + 1), Base64.DEFAULT)
            }
            address.startsWith("http") -> fetch(address, page) ?: return UNREADABLE
            else -> return UNREADABLE
        }
        val picture = decode(bytes) ?: return UNREADABLE
        return try { det.maxLevel(picture) } finally { picture.recycle() }
    }

    private fun fetch(address: String, page: String): ByteArray? {
        val conn = URL(address).openConnection() as HttpURLConnection
        return try {
            conn.connectTimeout = 8000
            conn.readTimeout = 8000
            conn.instanceFollowRedirects = true
            conn.setRequestProperty("User-Agent", agent())
            conn.setRequestProperty("Accept", "image/avif,image/webp,image/apng,image/*,*/*;q=0.8")
            if (page.startsWith("http")) conn.setRequestProperty("Referer", page)
            CookieManager.getInstance().getCookie(address)?.let { conn.setRequestProperty("Cookie", it) }
            if (conn.responseCode !in 200..299) return null
            val length = conn.contentLengthLong
            if (length > MAX_BYTES) return null
            conn.inputStream.use { input ->
                val out = java.io.ByteArrayOutputStream(if (length > 0) length.toInt() else 64 * 1024)
                val buf = ByteArray(16 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                    if (out.size() > MAX_BYTES) return null
                }
                out.toByteArray()
            }
        } catch (e: Exception) {
            Log.i("SafeWatch", "pictures: could not fetch ${address.take(80)}: ${e.message}")
            null
        } finally {
            conn.disconnect()
        }
    }

    /** Opens a picture at about the size the detector looks at, without opening it full size first. */
    private fun decode(bytes: ByteArray): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= SIZE) sample *= 2
        val opened = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }) ?: return null
        val longest = maxOf(opened.width, opened.height)
        if (longest <= SIZE) return opened
        val scale = SIZE.toFloat() / longest
        val small = Bitmap.createScaledBitmap(opened, (opened.width * scale).toInt().coerceAtLeast(1), (opened.height * scale).toInt().coerceAtLeast(1), true)
        if (small !== opened) opened.recycle()
        return small
    }

    fun close() {
        workers.shutdownNow()
    }

    companion object {
        private const val UNREADABLE = -1
        private const val SIZE = 320
        private const val MAX_BYTES = 12L * 1024 * 1024
    }
}
