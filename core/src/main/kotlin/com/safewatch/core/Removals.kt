package com.safewatch.core

import com.safewatch.core.tv.MiniJson

/** Something found in a video that the clean copy may leave out: a word, a whole line, or a scene. */
data class Removal(
    val startMs: Long,
    val endMs: Long,
    val kind: Kind,
    /** A word, or the kind of scene ("Nudity", "Kissing", "From the Parents Guide"). */
    val what: String,
    /** The caption line a word was in, or a few words on what a scene showed. */
    val detail: String = "",
    /** Who found it: the captions, the detector or Claude. */
    val source: String = "",
) {
    enum class Kind { WORD, LINE, SCENE }
}

/** One entry in the list of what a clean copy left out, placed on the copy's own timeline. */
data class RemovedItem(
    /** Where it is in the clean copy. A cut scene is where the copy jumps over it. */
    val atMs: Long,
    /** Where it was in the original. */
    val originalMs: Long,
    val kind: Removal.Kind,
    val what: String,
    val detail: String,
    val done: Done,
    /** How long the cut or blur lasts. */
    val lengthMs: Long,
    val source: String,
) {
    enum class Done { CUT, BLURRED, MUTED }
}

/** Turns what was found into the list a viewer reads before watching: only what the copy really leaves out, in order. */
object RemovalList {
    /** The time in the clean copy that [originalMs] of the original lands on, once the cuts are taken out. */
    fun copyTime(plan: CleanPlan, originalMs: Long): Long =
        plan.keep.sumOf { r -> (minOf(r.last, originalMs) - r.first).coerceAtLeast(0) }

    fun build(plan: CleanPlan, found: List<Removal>): List<RemovedItem> {
        val items = ArrayList<RemovedItem>()
        for (r in found.sortedBy { it.startMs }) {
            val mid = (r.startMs + r.endMs) / 2
            val cut = gapAround(plan, mid)
            val item = when {
                cut != null -> place(plan, r, RemovedItem.Done.CUT, cut.first, cut.last - cut.first)
                r.kind == Removal.Kind.SCENE -> plan.blur.firstOrNull { overlaps(it, r) }?.let { place(plan, r, RemovedItem.Done.BLURRED, maxOf(it.first, r.startMs), it.last - it.first) }
                else -> plan.mute.firstOrNull { overlaps(it, r) }?.let { place(plan, r, RemovedItem.Done.MUTED, maxOf(it.first, r.startMs), it.last - it.first) }
            } ?: continue // found, but left in by the viewer's settings
            items += item
        }
        return tidy(items)
    }

    /** The stretch of the original that was cut out around [ms], or null if [ms] is kept. */
    private fun gapAround(plan: CleanPlan, ms: Long): LongRange? {
        if (plan.keep.any { ms >= it.first && ms < it.last }) return null
        val before = plan.keep.lastOrNull { it.last <= ms }?.last ?: 0L
        val after = plan.keep.firstOrNull { it.first > ms }?.first ?: plan.durationMs
        return before..after
    }

    private fun overlaps(range: LongRange, r: Removal) = range.first < r.endMs && range.last > r.startMs

    private fun place(plan: CleanPlan, r: Removal, done: RemovedItem.Done, fromMs: Long, lengthMs: Long) =
        RemovedItem(copyTime(plan, fromMs), fromMs, r.kind, r.what, r.detail, done, lengthMs, r.source)

    /**
     * One entry per scene and per word: Claude reports a scene frame by frame, and a word can be found both in the
     * captions and by Claude, so neighbours that are the same thing become one.
     */
    private fun tidy(items: List<RemovedItem>): List<RemovedItem> {
        val out = ArrayList<RemovedItem>()
        for (item in items.sortedBy { it.originalMs }) {
            val i = out.indexOfLast { it.kind == item.kind && it.done == item.done }
            val last = out.getOrNull(i)
            val same = last != null && when (item.kind) {
                Removal.Kind.SCENE -> last.what == item.what && (item.originalMs <= last.originalMs + last.lengthMs + 1500 ||
                    (item.done == RemovedItem.Done.CUT && item.originalMs == last.originalMs))
                else -> last.what.equals(item.what, ignoreCase = true) && item.originalMs - last.originalMs < 2500
            }
            if (same && last != null) {
                val notes = listOf(last.detail, item.detail).filter { it.isNotBlank() }.distinct()
                out[i] = last.copy(
                    lengthMs = maxOf(last.lengthMs, item.originalMs + item.lengthMs - last.originalMs),
                    detail = if (item.kind == Removal.Kind.SCENE) notes.take(2).joinToString("; ") else last.detail.ifBlank { item.detail },
                    source = listOf(last.source, item.source).filter { it.isNotBlank() }.distinct().joinToString(" and "),
                )
            } else out += item
        }
        return out.sortedBy { it.atMs }
    }

    fun toJson(items: List<RemovedItem>): String = Json.write(items.map {
        mapOf("at" to it.atMs, "orig" to it.originalMs, "kind" to it.kind.name, "what" to it.what, "detail" to it.detail,
            "done" to it.done.name, "len" to it.lengthMs, "src" to it.source)
    })

    fun fromJson(text: String): List<RemovedItem> = try {
        (MiniJson.parse(text) as? List<*>).orEmpty().mapNotNull { e ->
            val m = e as? Map<*, *> ?: return@mapNotNull null
            fun long(k: String) = (m[k] as? Number)?.toLong() ?: 0L
            RemovedItem(long("at"), long("orig"),
                runCatching { Removal.Kind.valueOf(m["kind"].toString()) }.getOrDefault(Removal.Kind.SCENE),
                m["what"]?.toString().orEmpty(), m["detail"]?.toString().orEmpty(),
                runCatching { RemovedItem.Done.valueOf(m["done"].toString()) }.getOrDefault(RemovedItem.Done.CUT),
                long("len"), m["src"]?.toString().orEmpty())
        }
    } catch (e: Exception) {
        emptyList()
    }

    /** A short count for the top of the list, such as "3 scenes cut · 1 blurred · 12 words muted". */
    fun count(items: List<RemovedItem>): String {
        val cut = items.count { it.kind == Removal.Kind.SCENE && it.done == RemovedItem.Done.CUT }
        val blurred = items.count { it.done == RemovedItem.Done.BLURRED }
        val words = items.count { it.kind != Removal.Kind.SCENE && it.done == RemovedItem.Done.MUTED }
        val parts = ArrayList<String>()
        if (cut > 0) parts += "$cut ${if (cut == 1) "scene" else "scenes"} cut"
        if (blurred > 0) parts += "$blurred blurred"
        if (words > 0) parts += "$words ${if (words == 1) "word" else "words"} muted"
        return if (parts.isEmpty()) "Nothing was taken out" else parts.joinToString(" · ")
    }
}
