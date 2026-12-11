package com.safewatch.app.tv

import android.content.Context
import com.safewatch.core.Edit
import com.safewatch.core.Review
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * A Superclean waiting for the viewer's review before the clean copy is written: the downloaded original, and the
 * list of what will be blurred, cut and muted, which the viewer checks, adjusts and adds to on the review screen. Kept
 * in the app's own storage until it is finalized or thrown away, so it can be reviewed later, even after a restart.
 */
data class Draft(val dir: File) {
    val video: File get() = File(dir, "original.mp4")
    private val meta: File get() = File(dir, "draft.json")
    private val editsFile: File get() = File(dir, "edits.json")

    private val info: JSONObject by lazy { try { JSONObject(meta.readText()) } catch (e: Exception) { JSONObject() } }

    val title: String get() = info.optString("title", "Video")
    val durationMs: Long get() = info.optLong("durationMs")
    val createdAt: Long get() = info.optLong("createdAt")
    /** What it was made from, to make it again. */
    val source: CleanSource? get() = info.optString("source").takeIf { it.isNotEmpty() }?.let { try { CleanSource.fromJson(it) } catch (e: Exception) { null } }
    /** A copy the finished one takes the place of (a title Supercleaned again), if any. */
    val replaces: String? get() = info.optString("replaces").takeIf { it.isNotEmpty() }
    /** What the Superclean said about itself (captions missing, parts Claude could not check). */
    val notes: List<String> get() = info.optJSONArray("notes")?.let { a -> (0 until a.length()).map { a.optString(it) } }.orEmpty()

    fun edits(): List<Edit> = try { Review.fromJson(editsFile.readText()) } catch (e: Exception) { emptyList() }

    /** Saved as the viewer goes, so nothing is lost if they leave the review and come back. */
    fun save(edits: List<Edit>) {
        val part = File(dir, "edits.json.part")
        part.writeText(Review.toJson(edits))
        part.renameTo(editsFile)
    }

    fun exists(): Boolean = video.exists() && meta.exists()

    /** Throws it away: the downloaded original and the edits. */
    fun delete() { dir.deleteRecursively() }

    companion object {
        fun folder(context: Context): File = File(context.filesDir, "drafts").apply { mkdirs() }

        /** Every Superclean waiting for review, newest first. */
        fun all(context: Context): List<Draft> = folder(context).listFiles { f -> f.isDirectory }.orEmpty()
            .map { Draft(it) }.filter { it.exists() }.sortedByDescending { it.createdAt }

        fun find(context: Context, id: String): Draft? = Draft(File(folder(context), id)).takeIf { it.exists() }

        /** Keeps [original] (moved, not copied, where it can be) and what to take out, ready for review. */
        fun create(context: Context, original: File, source: CleanSource, durationMs: Long, notes: List<String>, edits: List<Edit>,
                   replaces: String?): Draft {
            val dir = File(folder(context), System.currentTimeMillis().toString()).apply { mkdirs() }
            val draft = Draft(dir)
            if (!original.renameTo(draft.video)) {
                original.copyTo(draft.video, overwrite = true)
                original.delete()
            }
            File(dir, "draft.json").writeText(JSONObject()
                .put("title", source.title).put("durationMs", durationMs).put("createdAt", System.currentTimeMillis())
                .put("source", source.toJson()).put("replaces", replaces ?: "").put("notes", JSONArray(notes)).toString())
            draft.save(edits)
            return draft
        }
    }
}
