package com.safewatch.app.tv

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import java.io.File

/**
 * Puts clean copies in the phone's Gallery too (Movies › edenOS), so they can be watched there or in any video app.
 * The Gallery's copy belongs to the viewer: deleting the copy in edenOS, or edenOS clearing old copies to save space,
 * leaves it where it is. Needs Android 10 or later, where an app may add videos to the Gallery without asking.
 */
object Gallery {
    const val FOLDER = "Movies/edenOS"

    val supported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    /** Copies [video] into the Gallery as "[title] (clean).mp4". Returns where it is, or null if it could not be done. */
    fun save(context: Context, video: File, title: String): Uri? {
        if (!supported || !video.exists()) return null
        val resolver = context.contentResolver
        val name = title.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]+"), " ").replace(Regex("\\s+"), " ").trim().take(80).ifEmpty { "Video" }
        val values = ContentValues().apply {
            put(MediaStore.Video.Media.DISPLAY_NAME, "$name (clean).mp4")
            put(MediaStore.Video.Media.TITLE, "$name (clean)")
            put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
            put(MediaStore.Video.Media.RELATIVE_PATH, FOLDER)
            put(MediaStore.Video.Media.IS_PENDING, 1)
        }
        val uri = try { resolver.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values) } catch (e: Exception) { null } ?: return null
        return try {
            resolver.openOutputStream(uri)?.use { out -> video.inputStream().use { it.copyTo(out, 1 shl 20) } } ?: throw IllegalStateException("no stream")
            resolver.update(uri, ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }, null, null)
            uri
        } catch (e: Exception) {
            // Half a video is worse than none: the unfinished entry goes.
            try { resolver.delete(uri, null, null) } catch (x: Exception) { /* already gone */ }
            com.safewatch.app.data.FilterLog.add("gallery: could not save ${video.name}: ${e.message}")
            null
        }
    }

    /** Whether a copy saved earlier is still in the Gallery (the viewer may have deleted it there). */
    fun has(context: Context, uri: String?): Boolean {
        if (uri.isNullOrEmpty() || !supported) return false
        return try {
            context.contentResolver.query(Uri.parse(uri), arrayOf(MediaStore.Video.Media._ID), null, null, null)?.use { it.count > 0 } == true
        } catch (e: Exception) {
            false
        }
    }
}
