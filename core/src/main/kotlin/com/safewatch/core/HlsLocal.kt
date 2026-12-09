package com.safewatch.core

/**
 * Turns a website's HLS stream into playlists that point at pieces saved on the phone.
 *
 * Downloading a stream by letting the player engine read it straight off the internet fails as soon as the
 * connection stalls for a few seconds. Instead edenOS saves each piece itself, retrying any that fail, and then
 * hands the player engine copies of the playlists that name the saved pieces, so joining them into one video
 * reads only from the phone. Encrypted streams are refused before this (see [StreamInfo.refusal]).
 */
object HlsLocal {
    /** One thing to download: an address (as written in the playlist), and a byte range of it when [length] >= 0. */
    data class Piece(val name: String, val uri: String, val offset: Long = 0, val length: Long = -1)

    /** A media playlist rewritten to name saved pieces, and the pieces to save for it. */
    data class Local(val playlist: String, val pieces: List<Piece>)

    /** The video playlist chosen from a master playlist, its #EXT-X-STREAM-INF line, and the sound playlist if separate. */
    data class Pick(val video: String, val streamInf: String, val audio: String?, val audioMedia: String?)

    private val EXTENSIONS = setOf("ts", "aac", "mp4", "m4s", "m4a", "m4v", "mp3", "ac3", "ec3", "cmfv", "cmfa", "fmp4")

    /**
     * Rewrites [media], naming each piece [prefix] + a number. Byte ranges are saved as pieces of their own, so the
     * rewritten playlist has none. Tags that only live streams use are dropped, and the end is marked.
     */
    fun localize(media: String, prefix: String): Local {
        val out = StringBuilder()
        val pieces = ArrayList<Piece>()
        val fragmented = media.contains("#EXT-X-MAP")
        var range: Pair<Long, Long?>? = null // length, offset
        val nextOffset = HashMap<String, Long>()
        var mapCount = 0
        var hasEnd = false
        for (raw in media.lines()) {
            val line = raw.trim()
            when {
                line.isEmpty() -> continue
                line.startsWith("#EXT-X-BYTERANGE:") -> {
                    val spec = line.substringAfter(':').trim()
                    range = spec.substringBefore('@').toLong() to spec.substringAfter('@', "").toLongOrNull()
                }
                line.startsWith("#EXT-X-MAP:") -> {
                    val attrs = attributes(line.substringAfter(':'))
                    val uri = attrs["URI"] ?: continue
                    val name = "${prefix}init$mapCount.mp4"
                    mapCount++
                    val r = attrs["BYTERANGE"]
                    pieces += if (r != null) Piece(name, uri, r.substringAfter('@', "0").toLongOrNull() ?: 0, r.substringBefore('@').toLong())
                        else Piece(name, uri)
                    out.append("#EXT-X-MAP:URI=\"").append(name).append("\"\n")
                }
                LIVE_ONLY.any { line.startsWith(it) } -> continue
                line.startsWith("#") -> {
                    if (line.startsWith("#EXT-X-ENDLIST")) hasEnd = true
                    out.append(line).append('\n')
                }
                else -> {
                    val name = prefix + String.format("%05d", pieces.size) + "." + extensionFor(line, fragmented)
                    val r = range
                    pieces += if (r != null) {
                        val offset = r.second ?: nextOffset[line] ?: 0
                        nextOffset[line] = offset + r.first
                        Piece(name, line, offset, r.first)
                    } else Piece(name, line)
                    range = null
                    out.append(name).append('\n')
                }
            }
        }
        if (!hasEnd) out.append("#EXT-X-ENDLIST\n")
        return Local(out.toString(), pieces)
    }

    private val LIVE_ONLY = listOf("#EXT-X-PART:", "#EXT-X-PART-INF", "#EXT-X-PRELOAD-HINT", "#EXT-X-SERVER-CONTROL",
        "#EXT-X-RENDITION-REPORT", "#EXT-X-SKIP")

    private fun extensionFor(uri: String, fragmented: Boolean): String {
        val path = uri.substringBefore('?').substringBefore('#')
        val ext = path.substringAfterLast('/').substringAfterLast('.', "").lowercase()
        return when {
            fragmented -> if (ext == "mp4" || ext == "m4s" || ext == "m4a" || ext == "m4v") ext else "m4s"
            ext in EXTENSIONS -> ext
            else -> "ts" // some sites name their pieces .jpg or .html; the engine looks inside to tell what they are
        }
    }

    /**
     * Chooses the video to save from a master playlist: the best picture up to 1080p (a 4K picture is slow to
     * save and no sharper on most TVs), and the sound that goes with it when the sound comes separately.
     */
    fun pick(master: String): Pick? {
        val lines = master.lines().map { it.trim() }
        data class Variant(val inf: String, val uri: String, val bandwidth: Long, val height: Int)
        val variants = ArrayList<Variant>()
        for (i in lines.indices) {
            if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue
            val uri = lines.drop(i + 1).firstOrNull { it.isNotEmpty() && !it.startsWith("#") } ?: continue
            val a = attributes(lines[i].substringAfter(':'))
            val bandwidth = (a["AVERAGE-BANDWIDTH"] ?: a["BANDWIDTH"])?.toLongOrNull() ?: 0
            val height = a["RESOLUTION"]?.substringAfter('x')?.toIntOrNull() ?: 0
            variants += Variant(lines[i], uri, bandwidth, height)
        }
        if (variants.isEmpty()) return null
        val fits = variants.filter { it.height in 1..1080 }.ifEmpty { variants.filter { it.height == 0 } }.ifEmpty { variants }
        val best = fits.maxWith(compareBy<Variant>({ it.height }, { it.bandwidth }))
        val group = attributes(best.inf.substringAfter(':'))["AUDIO"]
        var audio: String? = null
        var audioMedia: String? = null
        if (group != null) {
            val renditions = lines.filter { it.startsWith("#EXT-X-MEDIA:") }
                .map { it to attributes(it.substringAfter(':')) }
                .filter { (_, a) -> a["TYPE"] == "AUDIO" && a["GROUP-ID"] == group && a["URI"] != null }
            val chosen = renditions.firstOrNull { (_, a) -> a["DEFAULT"] == "YES" && english(a["LANGUAGE"]) }
                ?: renditions.firstOrNull { (_, a) -> english(a["LANGUAGE"]) }
                ?: renditions.firstOrNull { (_, a) -> a["DEFAULT"] == "YES" }
                ?: renditions.firstOrNull()
            if (chosen != null) { audio = chosen.second["URI"]; audioMedia = chosen.first }
        }
        return Pick(best.uri, best.inf, audio, audioMedia)
    }

    private fun english(language: String?) = language != null && (language.equals("en", true) || language.startsWith("en-", true) || language.equals("eng", true))

    /** A master playlist offering only the saved video, and the saved sound when it comes separately. */
    fun localMaster(pick: Pick, videoName: String, audioName: String?): String {
        val out = StringBuilder("#EXTM3U\n")
        val inf = attributes(pick.streamInf.substringAfter(':'))
        inf.remove("SUBTITLES")
        if (inf["CLOSED-CAPTIONS"] != "NONE") inf.remove("CLOSED-CAPTIONS")
        if (audioName != null && pick.audioMedia != null) {
            val media = attributes(pick.audioMedia.substringAfter(':'))
            media["GROUP-ID"] = "\"eden-sound\""
            media["URI"] = "\"$audioName\""
            media["DEFAULT"] = "YES"
            media["AUTOSELECT"] = "YES"
            out.append("#EXT-X-MEDIA:").append(write(media, quotedKeys = setOf("GROUP-ID", "URI", "NAME", "LANGUAGE", "CHANNELS", "CHARACTERISTICS", "ASSOC-LANGUAGE", "INSTREAM-ID"))).append('\n')
            inf["AUDIO"] = "eden-sound"
        } else inf.remove("AUDIO")
        out.append("#EXT-X-STREAM-INF:").append(write(inf, quotedKeys = setOf("CODECS", "AUDIO", "VIDEO", "SUBTITLES", "CLOSED-CAPTIONS", "SUPPLEMENTAL-CODECS", "PATHWAY-ID", "STABLE-VARIANT-ID"))).append('\n')
        out.append(videoName).append('\n')
        return out.toString()
    }

    /** An HLS attribute list (`A=1,B="x,y"`) as a map, with quotes taken off the values. */
    fun attributes(list: String): LinkedHashMap<String, String> {
        val out = LinkedHashMap<String, String>()
        var i = 0
        while (i < list.length) {
            val eq = list.indexOf('=', i)
            if (eq < 0) break
            val key = list.substring(i, eq).trim().trimStart(',').trim()
            var j = eq + 1
            val value: String
            if (j < list.length && list[j] == '"') {
                val close = list.indexOf('"', j + 1).let { if (it < 0) list.length else it }
                value = list.substring(j + 1, close)
                j = close + 1
            } else {
                val comma = list.indexOf(',', j).let { if (it < 0) list.length else it }
                value = list.substring(j, comma).trim()
                j = comma
            }
            if (key.isNotEmpty()) out[key] = value
            i = if (j < list.length && list[j] == ',') j + 1 else j + 1
        }
        return out
    }

    private fun write(attrs: Map<String, String>, quotedKeys: Set<String>): String = attrs.entries.joinToString(",") { (k, v) ->
        val bare = v.removeSurrounding("\"")
        if (k in quotedKeys) "$k=\"$bare\"" else "$k=$bare"
    }
}
