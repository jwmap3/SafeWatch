package com.safewatch.app.data

import android.content.Context
import android.content.SharedPreferences
import androidx.appcompat.app.AppCompatDelegate
import com.safewatch.core.Action
import com.safewatch.core.FilterSettings
import com.safewatch.core.Strictness

/** Everything the app remembers between launches, apart from marked scenes. */
object Prefs {
    const val THEME_SYSTEM = 0
    const val THEME_LIGHT = 1
    const val THEME_DARK = 2

    private fun prefs(ctx: Context): SharedPreferences =
        ctx.applicationContext.getSharedPreferences("safewatch", Context.MODE_PRIVATE)

    fun settings(ctx: Context): FilterSettings {
        val p = prefs(ctx)
        return FilterSettings(
            language = strictness(p.getString("language", null), Strictness.MEDIUM),
            blasphemy = p.getBoolean("blasphemy", true),
            nudity = strictness(p.getString("nudity", null), Strictness.MEDIUM),
            nudityAction = if (p.getString("nudityAction", null) == Action.SKIP.name) Action.SKIP else Action.BLUR,
            customWords = p.getStringSet("customWords", emptySet())!!.toSet(),
            allowedWords = p.getStringSet("allowedWords", emptySet())!!.toSet(),
            wordChoices = p.getStringSet("wordsOn", emptySet())!!.associateWith { true } +
                p.getStringSet("wordsOff", emptySet())!!.associateWith { false },
        )
    }

    fun save(ctx: Context, s: FilterSettings) {
        prefs(ctx).edit()
            .putString("language", s.language.name)
            .putBoolean("blasphemy", s.blasphemy)
            .putString("nudity", s.nudity.name)
            .putString("nudityAction", s.nudityAction.name)
            .putStringSet("customWords", s.customWords)
            .putStringSet("allowedWords", s.allowedWords)
            .putStringSet("wordsOn", s.wordChoices.filterValues { it }.keys)
            .putStringSet("wordsOff", s.wordChoices.filterValues { !it }.keys)
            .apply()
    }

    private fun strictness(name: String?, fallback: Strictness): Strictness =
        Strictness.entries.firstOrNull { it.name == name } ?: fallback

    /** Dark unless the viewer chooses otherwise. */
    fun themeMode(ctx: Context): Int = prefs(ctx).getInt("theme", THEME_DARK)

    fun setThemeMode(ctx: Context, mode: Int) {
        prefs(ctx).edit().putInt("theme", mode).apply()
        applyTheme(ctx)
    }

    fun applyTheme(ctx: Context) {
        AppCompatDelegate.setDefaultNightMode(
            when (themeMode(ctx)) {
                THEME_LIGHT -> AppCompatDelegate.MODE_NIGHT_NO
                THEME_DARK -> AppCompatDelegate.MODE_NIGHT_YES
                else -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
            }
        )
    }

    fun desktopSite(ctx: Context): Boolean = prefs(ctx).getBoolean("desktopSite", false)

    fun setDesktopSite(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("desktopSite", on).apply()

    /** Ids of the streaming services shown on the home screen and used by search. */
    fun connectedServices(ctx: Context): Set<String> =
        prefs(ctx).getStringSet("services", null)?.toSet() ?: Services.defaults

    fun setConnectedServices(ctx: Context, ids: Set<String>) =
        prefs(ctx).edit().putStringSet("services", ids).apply()

    /** The viewer's own key for the movie catalog; empty when none has been added. */
    fun catalogKey(ctx: Context): String = prefs(ctx).getString("catalogKey", "")!!.trim()

    fun setCatalogKey(ctx: Context, key: String) = prefs(ctx).edit().putString("catalogKey", key.trim()).apply()

    /** The page the browser was last on, so the Browser tab reopens there. */
    fun lastPage(ctx: Context): String? = prefs(ctx).getString("lastPage", null)

    fun setLastPage(ctx: Context, url: String) = prefs(ctx).edit().putString("lastPage", url).apply()

    /** Set once a sign-in started from Settings has been seen through on a service. */
    fun signInSeen(ctx: Context, serviceId: String): Boolean = prefs(ctx).getBoolean("signedIn.$serviceId", false)

    fun setSignInSeen(ctx: Context, serviceId: String, seen: Boolean) =
        prefs(ctx).edit().putBoolean("signedIn.$serviceId", seen).apply()

    /** True for two minutes after "Test the blur" is tapped: faces are blurred so the blur can be seen working. */
    fun testingBlur(ctx: Context): Boolean = System.currentTimeMillis() < prefs(ctx).getLong("testBlurUntil", 0)

    fun startBlurTest(ctx: Context) =
        prefs(ctx).edit().putLong("testBlurUntil", System.currentTimeMillis() + 2 * 60 * 1000).apply()

    /** Whether a video's captions are shown. Off by default: a word that is muted should not be printed on the screen instead. */
    fun showCaptions(ctx: Context): Boolean = prefs(ctx).getBoolean("showCaptions", false)

    fun setShowCaptions(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("showCaptions", on).apply()

    /** The strict choice: a video with no captions to go on plays without sound. */
    fun silentWithoutCaptions(ctx: Context): Boolean = prefs(ctx).getBoolean("silentWithoutCaptions", false)

    fun setSilentWithoutCaptions(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("silentWithoutCaptions", on).apply()

    /** Whether pages are stopped from opening new windows and from sending the browser somewhere else. */
    fun blockPopups(ctx: Context): Boolean = prefs(ctx).getBoolean("blockPopups", true)

    fun setBlockPopups(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("blockPopups", on).apply()

    // ---- Customisation ----

    /** Loudness of the app's own sounds, 0 to 100. */
    fun soundVolume(ctx: Context): Int = prefs(ctx).getInt("soundVolume", 80)

    fun setSoundVolume(ctx: Context, v: Int) = prefs(ctx).edit().putInt("soundVolume", v.coerceIn(0, 100)).apply()

    /** The tab the app opens on (one of MainActivity's TAB_ values). */
    fun startTab(ctx: Context): Int = prefs(ctx).getInt("startTab", 0)

    fun setStartTab(ctx: Context, tab: Int) = prefs(ctx).edit().putInt("startTab", tab).apply()

    /** The bottom tabs from left to right, as the viewer arranged them. Tabs added in later versions go at the end. */
    fun tabOrder(ctx: Context): List<Int> {
        val known = com.safewatch.app.MainActivity.TAB_ORDER
        val saved = prefs(ctx).getString("tabOrder", null)?.split(',')?.mapNotNull { it.trim().toIntOrNull() }.orEmpty()
        return (saved.filter { it in known } + known).distinct()
    }

    fun setTabOrder(ctx: Context, order: List<Int>) = prefs(ctx).edit().putString("tabOrder", order.joinToString(",")).apply()

    /** Tabs the viewer took off the bar. Settings can never be hidden, so this can always be undone. */
    fun hiddenTabs(ctx: Context): Set<Int> =
        prefs(ctx).getString("hiddenTabs", "")!!.split(',').mapNotNull { it.trim().toIntOrNull() }.toSet() - com.safewatch.app.MainActivity.TAB_FILTERS

    fun setHiddenTabs(ctx: Context, hidden: Set<Int>) =
        prefs(ctx).edit().putString("hiddenTabs", (hidden - com.safewatch.app.MainActivity.TAB_FILTERS).joinToString(",")).apply()

    /** Whether the tab bar shows each tab's name under its icon. */
    fun tabNames(ctx: Context): Boolean = prefs(ctx).getBoolean("tabNames", true)

    fun setTabNames(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("tabNames", on).apply()

    /**
     * The viewer's own Anthropic API key, for Superclean. Kept only on this phone, in the app's private
     * storage, and sent only to Anthropic.
     */
    // The key saved on this phone, or the one built into the download (BuildConfig.CLAUDE_KEY) until one is entered.
    fun claudeKey(ctx: Context): String =
        prefs(ctx).getString("claudeKey", null)?.takeIf { it.isNotEmpty() } ?: com.safewatch.app.BuildConfig.CLAUDE_KEY

    fun setClaudeKey(ctx: Context, key: String) = prefs(ctx).edit().putString("claudeKey", key.trim()).apply()

    /** Which Claude model Superclean uses. */
    fun claudeModel(ctx: Context): String = prefs(ctx).getString("claudeModel", com.safewatch.core.ClaudeApi.SONNET)!!

    fun setClaudeModel(ctx: Context, model: String) = prefs(ctx).edit().putString("claudeModel", model).apply()

    /**
     * What Superclean takes out unless changed for a title, by [com.safewatch.core.Superclean.Choice.id]. Choices saved
     * before Superclean was narrowed to the worst moments are set back to the new usual ones once, and scenes are
     * blurred rather than cut, so nothing saved from the broader version keeps taking out more than is wanted.
     */
    fun supercleanChoices(ctx: Context): Set<String> {
        narrowSuperclean(ctx)
        return prefs(ctx).getStringSet("supercleanChoices", null)?.toSet() ?: com.safewatch.core.Superclean.DEFAULT
    }

    fun setSupercleanChoices(ctx: Context, ids: Set<String>) = prefs(ctx).edit().putStringSet("supercleanChoices", ids).apply()

    /** Whether Superclean cuts scenes out (true) or blurs them (false, the usual). */
    fun supercleanCut(ctx: Context): Boolean {
        narrowSuperclean(ctx)
        return prefs(ctx).getBoolean("supercleanCut", false)
    }

    fun setSupercleanCut(ctx: Context, cut: Boolean) = prefs(ctx).edit().putBoolean("supercleanCut", cut).apply()

    /** Whether a Superclean waits for the viewer to review and finalize before the copy is written (the usual). */
    fun supercleanReview(ctx: Context): Boolean = prefs(ctx).getBoolean("reviewBeforeFinishing", true)

    fun setSupercleanReview(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("reviewBeforeFinishing", on).apply()

    private fun narrowSuperclean(ctx: Context) {
        val p = prefs(ctx)
        if (p.getInt("supercleanVersion", 0) >= 2) return
        p.edit().remove("supercleanChoices").remove("supercleanCut").remove("supercleanReview").remove("supercleanGuide")
            .putInt("supercleanVersion", 2).apply()
    }

    /** Whether the app opens with its short animation (the sunlit leaf falling into place). */
    fun openingAnimation(ctx: Context): Boolean = prefs(ctx).getBoolean("openingAnimation", true)

    fun setOpeningAnimation(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("openingAnimation", on).apply()


    /** The browser's search engine: "google", "duckduckgo" or "bing". */
    fun searchEngine(ctx: Context): String = prefs(ctx).getString("searchEngine", "google")!!

    fun setSearchEngine(ctx: Context, id: String) = prefs(ctx).edit().putString("searchEngine", id).apply()

    // Searches always ask for each engine's safe search, so explicit results are left out.
    fun searchPrefix(ctx: Context): String = when (searchEngine(ctx)) {
        "duckduckgo" -> "https://duckduckgo.com/?kp=1&q="
        "bing" -> "https://www.bing.com/search?adlt=strict&q="
        else -> "https://www.google.com/search?safe=active&q="
    }

    /** A running estimate, in US cents, of what Superclean has spent on this phone's Anthropic key. */
    fun supercleanSpentCents(ctx: Context): Long = prefs(ctx).getLong("supercleanSpentCents", 0L)

    fun addSupercleanSpent(ctx: Context, cents: Long) =
        prefs(ctx).edit().putLong("supercleanSpentCents", supercleanSpentCents(ctx) + cents).apply()

    fun resetSupercleanSpent(ctx: Context) = prefs(ctx).edit().putLong("supercleanSpentCents", 0L).apply()

    /** How many days scrubbed copies are kept before being deleted to save space; 0 keeps them until deleted by hand. */
    fun keepCopiesDays(ctx: Context): Int = prefs(ctx).getInt("keepCopiesDays", 7)

    fun setKeepCopiesDays(ctx: Context, days: Int) = prefs(ctx).edit().putInt("keepCopiesDays", days).apply()

    /** Whether each finished clean copy is also put in the phone's Gallery (the usual). */
    fun saveToGallery(ctx: Context): Boolean = prefs(ctx).getBoolean("saveToGallery", true)

    fun setSaveToGallery(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("saveToGallery", on).apply()

    /** Whether the browser refuses adult websites. */
    fun blockAdult(ctx: Context): Boolean = prefs(ctx).getBoolean("blockAdult", true)

    fun setBlockAdult(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("blockAdult", on).apply()

    /** Whether the browser refuses Twitter (X), Reddit and Instagram. */
    fun blockSocial(ctx: Context): Boolean = prefs(ctx).getBoolean("blockSocial", true)

    fun setBlockSocial(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("blockSocial", on).apply()

    /** Whether the browser's bar slides away while reading down a page. */
    fun hideBarWhileScrolling(ctx: Context): Boolean = prefs(ctx).getBoolean("autoHideBar", true)

    fun setHideBarWhileScrolling(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("autoHideBar", on).apply()

    /** How far the player's back and forward buttons jump, in seconds. */
    fun skipSeconds(ctx: Context): Int = prefs(ctx).getInt("skipSeconds", 10)

    fun setSkipSeconds(ctx: Context, s: Int) = prefs(ctx).edit().putInt("skipSeconds", s).apply()

    /** How hidden pictures look: "blur" (shapes and colours move, nothing can be made out) or "black". */
    fun hideStyle(ctx: Context): String = prefs(ctx).getString("hideStyle", "blur")!!

    fun setHideStyle(ctx: Context, style: String) = prefs(ctx).edit().putString("hideStyle", style).apply()

    /** A four-digit PIN asked for before Settings opens; empty for none. */
    fun settingsPin(ctx: Context): String = prefs(ctx).getString("settingsPin", "")!!

    fun setSettingsPin(ctx: Context, pin: String) = prefs(ctx).edit().putString("settingsPin", pin).apply()

    /** The browser's six quick links, as (name, address). Empty slots are left out. */
    fun quickLinks(ctx: Context): List<Pair<String, String>> {
        val saved = prefs(ctx).getString("quickLinks", null) ?: return DEFAULT_QUICK_LINKS
        return try {
            val list = org.json.JSONArray(saved)
            (0 until list.length()).map { list.getJSONArray(it).let { p -> p.getString(0) to p.getString(1) } }
        } catch (e: Exception) {
            DEFAULT_QUICK_LINKS
        }
    }

    fun setQuickLinks(ctx: Context, links: List<Pair<String, String>>) = prefs(ctx).edit().putString("quickLinks",
        org.json.JSONArray(links.take(6).map { org.json.JSONArray().put(it.first).put(it.second) }).toString()).apply()

    private val DEFAULT_QUICK_LINKS = listOf(
        "Google" to "https://www.google.com/",
        "YouTube" to "https://m.youtube.com/",
        "Wikipedia" to "https://en.m.wikipedia.org/",
        "Weather" to "https://weather.com/",
        "Pluto TV" to "https://pluto.tv/",
        "Tubi" to "https://tubitv.com/",
    )

    /** Whether a hidden second copy of a video may play ahead of the viewer, so scenes are hidden before they arrive. */
    fun lookAhead(ctx: Context): Boolean = prefs(ctx).getBoolean("lookAhead", true)

    fun setLookAhead(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("lookAhead", on).apply()

    /** Whether pictures on web pages in the browser are checked for nudity too, not only videos. */
    fun checkPictures(ctx: Context): Boolean = prefs(ctx).getBoolean("checkPictures", true)

    fun setCheckPictures(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("checkPictures", on).apply()

    // ---- Colours the viewer picked. 0 means "use the built-in colour". ----

    const val COLOR_PRIMARY = "colorPrimary"
    const val COLOR_BACKGROUND = "colorBackground"
    const val COLOR_CARD = "colorCard"

    // Read on every colour lookup, so the three values are kept in memory.
    @Volatile private var colors: Map<String, Int>? = null

    fun customColor(ctx: Context, which: String): Int {
        val known = colors ?: prefs(ctx).let { p ->
            listOf(COLOR_PRIMARY, COLOR_BACKGROUND, COLOR_CARD).associateWith { p.getInt(it, 0) }
        }.also { colors = it }
        return known[which] ?: 0
    }

    fun setCustomColor(ctx: Context, which: String, color: Int) {
        prefs(ctx).edit().putInt(which, color).apply()
        colors = null
    }

    // ---- Sounds ----

    fun soundPack(ctx: Context): String = prefs(ctx).getString("soundPack", "eden")!!

    /** Whether the small sounds (taps, moves along a row, switches) play; opening, playing and done always do. */
    fun smallSounds(ctx: Context): Boolean = prefs(ctx).getBoolean("smallSounds", true)
    fun setSmallSounds(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("smallSounds", on).apply()

    /** A light tick of vibration with taps. */
    fun haptics(ctx: Context): Boolean = prefs(ctx).getBoolean("haptics", false)
    fun setHaptics(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("haptics", on).apply()

    // ---- Look: corners, text size and motion, across the whole app ----

    /** 0 rounded (as made), 1 soft, 2 square. */
    fun corners(ctx: Context): Int = prefs(ctx).getInt("corners", 0)
    fun setCorners(ctx: Context, v: Int) = prefs(ctx).edit().putInt("corners", v).apply()

    /** 0 smaller, 1 standard, 2 larger. */
    fun textSize(ctx: Context): Int = prefs(ctx).getInt("textSize", 1)
    fun setTextSize(ctx: Context, v: Int) = prefs(ctx).edit().putInt("textSize", v).apply()

    /** 0 full, with springs and glides; 1 calm, quicker and plainer. */
    fun motion(ctx: Context): Int = prefs(ctx).getInt("motion", 0)
    fun setMotion(ctx: Context, v: Int) = prefs(ctx).edit().putInt("motion", v).apply()

    // ---- edenTV's look ----

    fun tvTheme(ctx: Context): String = prefs(ctx).getString("tvTheme", "eden")!!
    fun setTvTheme(ctx: Context, id: String) = prefs(ctx).edit().putString("tvTheme", id).apply()

    /** 0 small, 1 medium, 2 large. */
    fun tvTileSize(ctx: Context): Int = prefs(ctx).getInt("tvTileSize", 1)
    fun setTvTileSize(ctx: Context, v: Int) = prefs(ctx).edit().putInt("tvTileSize", v).apply()

    /** 0 rounded squares, 1 circles, 2 squares. */
    fun tvTileShape(ctx: Context): Int = prefs(ctx).getInt("tvTileShape", 0)
    fun setTvTileShape(ctx: Context, v: Int) = prefs(ctx).edit().putInt("tvTileShape", v).apply()

    /** Whether every app's name shows under it, not only the picked one's. */
    fun tvAllNames(ctx: Context): Boolean = prefs(ctx).getBoolean("tvAllNames", false)
    fun setTvAllNames(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("tvAllNames", on).apply()

    fun tvClock(ctx: Context): Boolean = prefs(ctx).getBoolean("tvClock", true)
    fun setTvClock(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("tvClock", on).apply()

    /** Whether the glow behind the row takes the colour of the picked app. */
    fun tvGlow(ctx: Context): Boolean = prefs(ctx).getBoolean("tvGlow", true)
    fun setTvGlow(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("tvGlow", on).apply()

    /** Whether the background drifts slowly. */
    fun tvMotion(ctx: Context): Boolean = prefs(ctx).getBoolean("tvMotion", true)
    fun setTvMotion(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("tvMotion", on).apply()

    fun setSoundPack(ctx: Context, id: String) = prefs(ctx).edit().putString("soundPack", id).apply()

    fun starshipUnlocked(ctx: Context): Boolean = prefs(ctx).getBoolean("starship", false)

    fun unlockStarship(ctx: Context) = prefs(ctx).edit().putBoolean("starship", true).apply()

    // ---- First launch ----

    fun welcomed(ctx: Context): Boolean = prefs(ctx).getBoolean("welcomed", false)

    fun setWelcomed(ctx: Context) = prefs(ctx).edit().putBoolean("welcomed", true).apply()

    // ---- YouTube ----

    /** Channels the viewer follows inside edenOS, as channel id to name. Kept on the phone only. */
    fun followedChannels(ctx: Context): Map<String, String> =
        prefs(ctx).getStringSet("ytFollowing", emptySet())!!.associate { it.substringBefore('|') to it.substringAfter('|') }

    fun setFollowing(ctx: Context, channelId: String, name: String, follow: Boolean) {
        val all = followedChannels(ctx).toMutableMap()
        if (follow) all[channelId] = name else all.remove(channelId)
        prefs(ctx).edit().putStringSet("ytFollowing", all.map { "${it.key}|${it.value}" }.toSet()).apply()
    }

    /** Subjects whose videos fill the YouTube tab's shelves. */
    fun youtubeTopics(ctx: Context): List<String> =
        prefs(ctx).getString("ytTopics", null)?.split('\n')?.filter { it.isNotBlank() }
            ?: listOf("New movie trailers", "Documentaries", "Music videos", "Science explained")

    fun setYoutubeTopics(ctx: Context, topics: List<String>) =
        prefs(ctx).edit().putString("ytTopics", topics.joinToString("\n")).apply()
}
