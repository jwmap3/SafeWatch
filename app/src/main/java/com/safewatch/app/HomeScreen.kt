package com.safewatch.app

import android.graphics.Typeface
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.safewatch.app.data.Catalog
import com.safewatch.app.data.Prefs
import com.safewatch.app.data.Services
import com.safewatch.app.data.Shelf
import com.safewatch.app.data.Title
import com.safewatch.app.ui.Images
import com.safewatch.app.ui.Sounds
import com.safewatch.app.ui.Ui
import java.time.LocalDate

/**
 * The home tab: a featured title, the viewer's services, and shelves of what
 * is new on each one. Saved shelves show at once; fresh ones replace them
 * every time the app is opened.
 */
@androidx.media3.common.util.UnstableApi
class HomeScreen(private val activity: MainActivity) {

    private val column: LinearLayout
    /** Your Scrubbed Movies: Supercleans and clean copies being made, waiting, and ready. Updated as they go. */
    private val scrubbed = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }
    private val onTvChange: () -> Unit = { if (!activity.isDestroyed) updateScrubbed() }

    /** The tile for the copy being made, kept so its progress can move on without redrawing the shelf. */
    private class MakingTile(val title: String, val badge: TextView, val under: TextView?, val bar: android.widget.ProgressBar?)
    private var makingTile: MakingTile? = null
    private var shelfKey = ""

    /** What decides the shelf's tiles, apart from how far the copy being made has got. */
    private fun shelfKey(): String {
        val tv = com.safewatch.app.tv.TvState
        val job = tv.job
        return listOf(job?.title, job?.finished == true, job?.error, tv.queued.joinToString("|"), tv.lastFailure(activity)?.first).joinToString("·")
    }

    private fun updateScrubbed() {
        val job = com.safewatch.app.tv.TvState.job
        val tile = makingTile
        if (job != null && tile != null && !job.finished && job.error == null && job.title == tile.title && shelfKey() == shelfKey) {
            tile.badge.text = if (job.percent >= 0) "${job.percent}%" else "Starting"
            tile.under?.text = makingLine(job)
            tile.bar?.let { it.isIndeterminate = job.percent < 0; if (job.percent >= 0) it.progress = job.percent }
        } else showScrubbed()
    }

    /** "Picture 140 of 900 · 3.1 a second", or the step when there is nothing more to say. */
    private fun makingLine(job: com.safewatch.app.tv.TvState.Job): String {
        val stuck = job.movedAt > 0 && System.currentTimeMillis() - job.movedAt >= com.safewatch.app.tv.TvState.STALL_MS
        return when {
            stuck -> "No progress for a while"
            job.detail.isNotBlank() -> job.detail
            else -> job.step
        }
    }
    val view: View
    private var shown: List<Shelf>? = null
    private var shownFor = ""
    private var loading = false
    private var loadedAt = 0L

    init {
        val (page, col) = Ui.page(activity, padded = false)
        view = page
        column = col
        com.safewatch.app.tv.TvState.listeners += onTvChange
        showScrubbed()
    }

    /** Called when the app closes, so the progress updates stop. */
    fun release() {
        com.safewatch.app.tv.TvState.listeners -= onTvChange
    }

    /** Called whenever the home tab comes back into view. */
    fun refresh() {
        // The shelves depend on which services are chosen and on the catalog in use.
        val state = Prefs.connectedServices(activity).sorted().joinToString(",") + "|" + Prefs.catalogKey(activity)
        if (state != shownFor) {
            if (shownFor.isNotEmpty()) Catalog.reset(activity)
            shownFor = state
            shown = null
            loadedAt = 0
        }
        if (shown == null) {
            val saved = Catalog.savedHome(activity)
            if (saved != null) render(saved) else renderMessage("Loading titles…", retry = false)
        }
        if (!loading && System.currentTimeMillis() - loadedAt > REFRESH_AFTER_MS) load()
        showScrubbed()
    }

    /** Your Scrubbed Movies, as a shelf like the others: one tile for each being scrubbed, waiting, ready or not made. */
    private fun showScrubbed() {
        val ctx = activity
        scrubbed.removeAllViews()
        makingTile = null
        shelfKey = shelfKey()
        val tv = com.safewatch.app.tv.TvState
        val job = tv.job
        val making = job?.takeIf { !it.finished && it.error == null }
        val failed = job?.takeIf { it.error != null }?.let { it.title to it.error.orEmpty() } ?: tv.lastFailure(ctx)
        val ready = com.safewatch.app.tv.CleanCopy.all(ctx).take(12)
        scrubbed.addView(Ui.shelfTitle(ctx, "Your Scrubbed Movies"))
        val strip = LinearLayout(ctx).apply { setPadding(Ui.dp(ctx, 20), 0, Ui.dp(ctx, 10), 0) }

        fun badge(text: String, colour: Int) = TextView(ctx).apply {
            this.text = text
            textSize = 11f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setTextColor(android.graphics.Color.WHITE)
            background = Ui.rounded(colour, Ui.dp(ctx, 6).toFloat())
            setPadding(Ui.dp(ctx, 6), Ui.dp(ctx, 2), Ui.dp(ctx, 6), Ui.dp(ctx, 2))
        }
        fun tile(title: String, status: String, colour: Int, under: String?, progress: Int? = null, thumb: String? = null, onClick: () -> Unit): MakingTile {
            val poster = Ui.poster(ctx, title, thumb, 118, onClick)
            val badgeView = badge(status, colour)
            var underView: TextView? = null
            var barView: android.widget.ProgressBar? = null
            poster.addView(badgeView, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply {
                leftMargin = Ui.dp(ctx, 6); topMargin = Ui.dp(ctx, 6)
            })
            if (progress != null) poster.addView(android.widget.ProgressBar(ctx, null, android.R.attr.progressBarStyleHorizontal).also { barView = it }.apply {
                isIndeterminate = progress < 0
                max = 100
                this.progress = progress.coerceAtLeast(0)
                progressTintList = android.content.res.ColorStateList.valueOf(Ui.color(ctx, R.color.accent))
                indeterminateTintList = progressTintList
            }, FrameLayout.LayoutParams(-1, Ui.dp(ctx, 10), Gravity.BOTTOM).apply {
                leftMargin = Ui.dp(ctx, 6); rightMargin = Ui.dp(ctx, 6); bottomMargin = Ui.dp(ctx, 4)
            })
            strip.addView(LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                addView(poster)
                if (under != null) addView(TextView(ctx).also { underView = it }.apply {
                    text = under
                    textSize = 11f
                    maxLines = 2
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    setTextColor(Ui.color(ctx, R.color.text_secondary))
                    setPadding(0, Ui.dp(ctx, 4), 0, 0)
                }, LinearLayout.LayoutParams(Ui.dp(ctx, 118), -2))
            }, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = Ui.dp(ctx, 10) })
            return MakingTile(title, badgeView, underView, barView)
        }

        val accent = Ui.color(ctx, R.color.accent)
        if (making != null) {
            // Tapping opens the TV screen, where the speed and how long since it last moved on are shown live.
            makingTile = tile(making.title, if (making.percent >= 0) "${making.percent}%" else "Starting", accent, makingLine(making), making.percent) {
                ctx.startActivity(android.content.Intent(ctx, com.safewatch.app.tv.TvActivity::class.java))
            }
        }
        for (title in tv.queued) {
            tile(title, "Waiting", android.graphics.Color.rgb(110, 110, 118), "Next in line") {
                android.app.AlertDialog.Builder(ctx).setMessage("Take $title off the list?")
                    .setPositiveButton("Take off") { _, _ -> com.safewatch.app.tv.TvService.drop(ctx, title) }
                    .setNegativeButton("Keep", null).show()
            }
        }
        if (failed != null) {
            tile(failed.first, "Not made", android.graphics.Color.rgb(214, 69, 65), "Tap to see why") {
                android.app.AlertDialog.Builder(ctx).setTitle(failed.first).setMessage(failed.second)
                    .setPositiveButton("Dismiss") { _, _ -> if (tv.job?.error != null) tv.job = null; tv.clearFailure(ctx); showScrubbed() }
                    .setNegativeButton("Close", null).show()
            }
        }
        for (draft in com.safewatch.app.tv.Draft.all(ctx)) {
            tile(draft.title, "Review", android.graphics.Color.rgb(232, 154, 44), "Check, fix, then finalize") {
                ctx.startActivity(com.safewatch.app.tv.ReviewActivity.intent(ctx, draft))
            }
        }
        for (copy in ready) {
            tile(copy.title, "Ready", accent, copy.title, thumb = copy.thumb?.absolutePath) {
                com.safewatch.app.tv.ScrubbedSheet.show(ctx, copy) { showScrubbed() }
            }
        }
        // Covers for copies that do not have one yet; the shelf is drawn again once they are made.
        com.safewatch.app.tv.CleanCopy.makeMissingThumbs(ctx, ready) { if (!ctx.isDestroyed) showScrubbed() }
        if (strip.childCount == 0) {
            tile("Tap Superclean while a movie plays", "Empty", android.graphics.Color.rgb(110, 110, 118), null) {
                Ui.toast(ctx, "While a movie plays, tap Superclean at the top of the player")
            }
        }
        scrubbed.addView(HorizontalScrollView(ctx).apply {
            isHorizontalScrollBarEnabled = false
            addView(strip)
        })
    }

    /** Puts Your Scrubbed Movies among the shelves, just after the services, wherever the page is drawn from. */
    private fun addScrubbed() {
        (scrubbed.parent as? android.view.ViewGroup)?.removeView(scrubbed)
        column.addView(scrubbed)
    }

    private fun load() {
        loading = true
        val state = shownFor
        Thread {
            val fresh = try { Catalog.loadHome(activity.applicationContext) } catch (e: Exception) { null }
            activity.runOnUiThread {
                loading = false
                if (activity.isDestroyed || state != shownFor) return@runOnUiThread
                when {
                    fresh == null -> if (shown == null) renderMessage("Titles could not be loaded. Check your connection.", retry = true)
                    fresh.isEmpty() -> if (shown == null) renderMessage("Nothing new was found for your services.", retry = true)
                    else -> {
                        loadedAt = System.currentTimeMillis()
                        if (fresh != shown) render(fresh)
                    }
                }
            }
        }.start()
    }

    /** The top of Home: the edenOS mark and name in the middle, TV Mode at one side and Send to TV at the other. */
    private fun header(): View = FrameLayout(activity).apply {
        setPadding(Ui.dp(context, 8), Ui.dp(context, 8), Ui.dp(context, 8), Ui.dp(context, 6))
        addView(LinearLayout(context).apply {
            gravity = Gravity.CENTER_VERTICAL
            contentDescription = "edenOS"
            addView(Ui.logo(context, 34))
            addView(com.safewatch.app.ui.Brand.wordmark(context, 23f), LinearLayout.LayoutParams(-2, -2).apply { marginStart = Ui.dp(context, 8) })
            setOnClickListener { onNameTapped() }
        }, FrameLayout.LayoutParams(-2, Ui.dp(context, 46), Gravity.CENTER))
        addView(Ui.iconButton(context, R.drawable.ic_tv, "edenTV") { com.safewatch.app.tv.TvModeActivity.open(activity) },
            FrameLayout.LayoutParams(Ui.dp(context, 46), Ui.dp(context, 46), Gravity.START or Gravity.CENTER_VERTICAL))
        addView(Ui.iconButton(context, R.drawable.ic_cast, "Send to TV") { Ui.sendToTv(activity) },
            FrameLayout.LayoutParams(Ui.dp(context, 46), Ui.dp(context, 46), Gravity.END or Gravity.CENTER_VERTICAL))
    }

    private var nameTaps = 0

    private fun onNameTapped() {
        if (Prefs.starshipUnlocked(activity) || ++nameTaps < 7) return
        Prefs.unlockStarship(activity)
        Prefs.setSoundPack(activity, "starship")
        Sounds.play(activity, Sounds.PLAY)
        Ui.toast(activity, "Starship sounds unlocked. Change them in Settings.")
    }

    private fun services(): View {
        val strip = LinearLayout(activity).apply {
            setPadding(Ui.dp(context, 20), Ui.dp(context, 14), Ui.dp(context, 12), 0)
        }
        for (service in Services.connected(activity)) {
            strip.addView(Ui.chip(activity, service.name, strong = true) { ServiceActivity.open(activity, service) })
        }
        strip.addView(Ui.chip(activity, "Edit") { activity.editServices { refresh() } })
        return HorizontalScrollView(activity).apply {
            isHorizontalScrollBarEnabled = false
            addView(strip)
        }
    }

    private fun footer() {
        column.addView(Ui.shelfTitle(activity, "On this phone"))
        column.addView(FrameLayout(activity).apply {
            setPadding(Ui.dp(context, 20), 0, Ui.dp(context, 20), 0)
            addView(Ui.card(context).apply {
                addView(Ui.row(context, "Open a video file") { activity.pickVideo.launch(arrayOf("video/*")) })
            })
        })
    }

    private fun renderMessage(text: String, retry: Boolean) {
        column.removeAllViews()
        column.addView(header())
        column.addView(services())
        addScrubbed()
        column.addView(TextView(activity).apply {
            this.text = text
            textSize = 15f
            gravity = Gravity.CENTER
            setTextColor(Ui.color(context, R.color.text_secondary))
            setPadding(Ui.dp(context, 32), Ui.dp(context, 72), Ui.dp(context, 32), Ui.dp(context, 20))
        })
        if (retry) column.addView(FrameLayout(activity).apply {
            addView(Ui.pill(context, "Try again", filled = false) {
                renderMessage("Loading titles…", retry = false)
                load()
            }, FrameLayout.LayoutParams(-2, -2, Gravity.CENTER_HORIZONTAL))
            setPadding(0, 0, 0, Ui.dp(context, 48))
        })
        footer()
    }

    private fun render(shelves: List<Shelf>) {
        shown = shelves
        column.removeAllViews()
        column.addView(header())
        // A different featured title each day, taken from the first shelf.
        val candidates = shelves.first().titles.filter { it.poster != null }.take(7)
        if (candidates.isNotEmpty()) column.addView(hero(candidates[(LocalDate.now().toEpochDay() % candidates.size).toInt()]))
        column.addView(services())
        addScrubbed()
        for (shelf in shelves) {
            column.addView(Ui.shelfTitle(activity, shelf.name))
            val strip = LinearLayout(activity).apply { setPadding(Ui.dp(context, 20), 0, Ui.dp(context, 10), 0) }
            for (title in shelf.titles) {
                strip.addView(Ui.poster(activity, title.name, title.thumbnail, 118) { TitleActivity.open(activity, title) }.apply {
                    (layoutParams as LinearLayout.LayoutParams).marginEnd = Ui.dp(context, 10)
                })
            }
            column.addView(HorizontalScrollView(activity).apply {
                isHorizontalScrollBarEnabled = false
                addView(strip)
            })
        }
        footer()
    }

    /** The large featured title at the top. */
    private fun hero(title: Title): View {
        val bg = Ui.color(activity, R.color.bg)
        val service = Services.byId(title.serviceId)
        return FrameLayout(activity).apply {
            val width = resources.displayMetrics.widthPixels
            layoutParams = LinearLayout.LayoutParams(-1, (width * 1.18f).toInt())
            addView(ImageView(context).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                title.poster?.let { Images.load(it, this, minWidth = 700) }
            }, FrameLayout.LayoutParams(-1, -1))
            addView(View(context).apply { background = Ui.fade(bg) }, FrameLayout.LayoutParams(-1, -1))
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(Ui.dp(context, 20), 0, Ui.dp(context, 20), Ui.dp(context, 4))
                addView(TextView(context).apply {
                    text = listOfNotNull(service?.let { "New on ${it.name}" }, title.kind).joinToString("  ·  ").uppercase()
                    textSize = 12f
                    letterSpacing = 0.06f
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    setTextColor(Ui.color(context, R.color.text_secondary))
                })
                addView(TextView(context).apply {
                    text = title.name
                    textSize = 32f
                    maxLines = 2
                    typeface = Typeface.create("sans-serif", Typeface.BOLD)
                    letterSpacing = -0.02f
                    setTextColor(Ui.color(context, R.color.text))
                    setPadding(0, Ui.dp(context, 4), 0, Ui.dp(context, 14))
                })
                addView(LinearLayout(context).apply {
                    addView(Ui.actionButton(context, "Watch", iconRes = R.drawable.ic_play) { TitleActivity.watch(activity, title) },
                        LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(context, 10) })
                    addView(Ui.actionButton(context, "Details", filled = false) { TitleActivity.open(activity, title) },
                        LinearLayout.LayoutParams(0, -2, 1f))
                })
            }, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
            // A sliver of the page colour along the bottom edge, so no line of the picture shows under the fade.
            addView(View(context).apply { setBackgroundColor(bg) }, FrameLayout.LayoutParams(-1, Ui.dp(context, 2), Gravity.BOTTOM))
            setOnClickListener { TitleActivity.open(activity, title) }
        }
    }

    private companion object {
        const val REFRESH_AFTER_MS = 10 * 60 * 1000L
    }
}
