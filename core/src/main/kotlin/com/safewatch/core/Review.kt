package com.safewatch.core

import com.safewatch.core.tv.MiniJson

/**
 * One thing a Superclean will take out, as the review screen shows it before the copy is finished: a stretch of the
 * original video to blur, cut or mute, and what it is. The viewer can move its start and end, change blur to cut,
 * delete it (leaving that part in), or add one of their own.
 */
data class Edit(
    val id: Int,
    val startMs: Long,
    val endMs: Long,
    val action: Act,
    /** "Nudity", "From the Parents Guide", a word, or "Added by you". */
    val what: String,
    /** A few words on what the scene shows, or the caption line a word is in. */
    val detail: String = "",
    /** Who found it: Claude, the nudity detector, the captions, or you. */
    val source: String = "",
    /** Whether the viewer has looked at it and said it is right. */
    val checked: Boolean = false,
) {
    enum class Act { BLUR, CUT, MUTE }

    val lengthMs: Long get() = endMs - startMs
    val isScene: Boolean get() = action != Act.MUTE
}

/** Turning what a Superclean found into edits to review, and the reviewed edits into the clean copy's plan. */
object Review {
    /** The shortest a blur, cut or silence can be made by dragging. */
    const val SHORTEST_MS = 200L

    /**
     * The edits for a first look: each stretch the plan would blur, cut or mute, named by what was found in it. Two
     * finds side by side that the plan joined into one stretch are one edit, named by both.
     */
    fun edits(plan: CleanPlan, found: List<Removal>): List<Edit> {
        val out = ArrayList<Edit>()
        var id = 1
        fun scenesIn(r: LongRange) = found.filter { it.kind == Removal.Kind.SCENE && it.startMs < r.last && it.endMs > r.first }
        fun named(r: LongRange, act: Edit.Act): Edit {
            val scenes = scenesIn(r)
            val what = scenes.map { it.what }.distinct()
            return Edit(id++, r.first, r.last, act, what.take(2).joinToString(" and ").ifEmpty { "A scene" },
                scenes.map { it.detail }.filter { it.isNotEmpty() }.distinct().take(2).joinToString("; "),
                scenes.map { it.source }.filter { it.isNotEmpty() }.distinct().joinToString(" and "))
        }
        for (r in cuts(plan)) out += named(r, Edit.Act.CUT)
        for (r in plan.blur) out += named(r, Edit.Act.BLUR)
        for (r in plan.mute) {
            val words = found.filter { it.kind != Removal.Kind.SCENE && it.startMs < r.last && it.endMs > r.first }
            val first = words.firstOrNull()
            val what = when {
                first == null -> "A word"
                first.kind == Removal.Kind.LINE -> "A line"
                else -> words.filter { it.kind == Removal.Kind.WORD }.map { it.what }.distinctBy { it.lowercase() }.take(3).joinToString(", ")
            }
            out += Edit(id++, r.first, r.last, Edit.Act.MUTE, what.ifEmpty { "A word" }, first?.detail.orEmpty(),
                words.map { it.source }.filter { it.isNotEmpty() }.distinct().joinToString(" and "))
        }
        return out.sortedWith(compareBy({ it.startMs }, { it.action.ordinal }))
    }

    /** The stretches of the original the plan leaves out. */
    fun cuts(plan: CleanPlan): List<LongRange> {
        val out = ArrayList<LongRange>()
        var at = 0L
        for (k in plan.keep) {
            if (k.first > at) out += at..k.first
            at = k.last
        }
        if (at < plan.durationMs) out += at..plan.durationMs
        return out
    }

    /** The plan for the finished copy, from the edits as the viewer left them. */
    fun plan(durationMs: Long, edits: List<Edit>): CleanPlan = CleanPlanner.fromRanges(durationMs,
        edits.filter { it.action == Edit.Act.CUT }.map { it.startMs..it.endMs },
        edits.filter { it.action == Edit.Act.MUTE }.map { it.startMs..it.endMs },
        edits.filter { it.action == Edit.Act.BLUR }.map { it.startMs..it.endMs })

    /** The list a viewer reads before watching the finished copy, from the edits. */
    fun removed(plan: CleanPlan, edits: List<Edit>): List<RemovedItem> = RemovalList.build(plan, edits.map { e ->
        val kind = when {
            e.isScene -> Removal.Kind.SCENE
            e.what == "A line" -> Removal.Kind.LINE
            else -> Removal.Kind.WORD
        }
        Removal(e.startMs, e.endMs, kind, e.what, e.detail, e.source)
    })

    /** [edit] with its start or end moved to [toMs], kept inside the video and at least [SHORTEST_MS] long. */
    fun moveStart(edit: Edit, toMs: Long): Edit = edit.copy(startMs = toMs.coerceIn(0, edit.endMs - SHORTEST_MS))

    fun moveEnd(edit: Edit, toMs: Long, durationMs: Long): Edit = edit.copy(endMs = toMs.coerceIn(edit.startMs + SHORTEST_MS, durationMs))

    /** [edit] moved whole by [byMs], kept inside the video. */
    fun shift(edit: Edit, byMs: Long, durationMs: Long): Edit {
        val by = byMs.coerceIn(-edit.startMs, durationMs - edit.endMs)
        return edit.copy(startMs = edit.startMs + by, endMs = edit.endMs + by)
    }

    /** A new edit of the viewer's own at [atMs]: three seconds of blur, or the given [action]. */
    fun added(edits: List<Edit>, atMs: Long, durationMs: Long, action: Edit.Act = Edit.Act.BLUR, lengthMs: Long = 3000): Edit {
        val start = atMs.coerceIn(0, maxOf(0, durationMs - SHORTEST_MS))
        return Edit((edits.maxOfOrNull { it.id } ?: 0) + 1, start, minOf(durationMs, start + lengthMs), action, "Added by you", "", "you", checked = true)
    }

    /** What each kind of edit is called on the screen. */
    fun word(action: Edit.Act): String = when (action) {
        Edit.Act.BLUR -> "Blurred"
        Edit.Act.CUT -> "Cut"
        Edit.Act.MUTE -> "Muted"
    }

    fun toJson(edits: List<Edit>): String = Json.write(edits.map {
        mapOf("id" to it.id, "start" to it.startMs, "end" to it.endMs, "act" to it.action.name, "what" to it.what,
            "detail" to it.detail, "src" to it.source, "checked" to it.checked)
    })

    fun fromJson(text: String): List<Edit> = try {
        (MiniJson.parse(text) as? List<*>).orEmpty().mapNotNull { e ->
            val m = e as? Map<*, *> ?: return@mapNotNull null
            fun long(k: String) = (m[k] as? Number)?.toLong() ?: 0L
            Edit(long("id").toInt(), long("start"), long("end"),
                runCatching { Edit.Act.valueOf(m["act"].toString()) }.getOrDefault(Edit.Act.BLUR),
                m["what"]?.toString().orEmpty(), m["detail"]?.toString().orEmpty(), m["src"]?.toString().orEmpty(), m["checked"] == true)
        }.filter { it.endMs > it.startMs }
    } catch (e: Exception) {
        emptyList()
    }
}
