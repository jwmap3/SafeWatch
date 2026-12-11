package com.safewatch.app.tv

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.SeekParameters
import androidx.media3.ui.PlayerView
import com.safewatch.app.R
import com.safewatch.app.ui.Ui
import com.safewatch.core.Edit
import com.safewatch.core.Review

/**
 * The review before a Superclean's copy is written. Everything Superclean found is listed; tapping one plays the
 * video from just before it, shown as the copy will be (blurred, cut or silent there), so the viewer can see whether it
 * covers the whole moment. If it does not, its start and end are dragged on a close-up of the timeline (or set to where
 * the video is paused), it can be changed between blur and cut, kept in, or a new one added. Nothing is written until
 * the viewer taps Finalize; until then everything is saved as they go, so they can stop and come back later.
 */
@UnstableApi
class ReviewActivity : Activity() {
    override fun attachBaseContext(newBase: Context) {
        super.attachBaseContext(com.safewatch.app.ui.Look.wrap(newBase))
    }

    private lateinit var draft: Draft
    private var edits = ArrayList<Edit>()
    private var durationMs = 0L
    private var selectedId = -1
    /** Whether the video is shown as the copy will be (true) or as it is, with every edit only marked (false). */
    private var preview = true
    private var showWords = false
    /** Where "Play it" stops by itself, or -1. */
    private var stopAt = -1L
    /** While a handle is being dragged: the video is shown as it is, paused at the edge being moved. */
    private var dragging = false

    private lateinit var player: ExoPlayer
    private lateinit var playerView: PlayerView
    private lateinit var cover: View
    private lateinit var chip: TextView
    private lateinit var clock: TextView
    private lateinit var playButton: TextView
    private lateinit var overview: Overview
    private lateinit var zoom: Zoom
    private lateinit var editor: LinearLayout
    private lateinit var editorTitle: TextView
    private lateinit var editorDetail: TextView
    private lateinit var editorTimes: TextView
    private lateinit var kindRow: LinearLayout
    private lateinit var list: LinearLayout
    private lateinit var counts: TextView
    private lateinit var modeRow: LinearLayout
    private var hidden = false
    private var muted = false

    private val ui = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val found = intent.getStringExtra(EXTRA_DRAFT)?.let { Draft.find(this, it) }
        if (found == null) {
            Ui.toast(this, "This review is no longer here")
            finish()
            return
        }
        draft = found
        durationMs = draft.durationMs
        edits = ArrayList(draft.edits())
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        build()
        player = ExoPlayer.Builder(this).build().apply {
            // Exact seeking, so the frame shown is the frame at the time on the timeline.
            setSeekParameters(SeekParameters.EXACT)
            setMediaItem(MediaItem.fromUri(Uri.fromFile(draft.video)))
            prepare()
            addListener(object : Player.Listener {
                override fun onIsPlayingChanged(isPlaying: Boolean) { playButton.text = if (isPlaying) "❚❚" else "▶" }
            })
        }
        playerView.player = player
        if (durationMs <= 0) durationMs = maxOf(1, player.duration)
        showList()
        select(edits.firstOrNull { !it.checked && it.isScene }?.id ?: -1, seek = false)
        ui.post(tick)
    }

    override fun onPause() {
        super.onPause()
        if (::player.isInitialized) player.pause()
        if (::draft.isInitialized && draft.exists()) draft.save(edits)
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        if (::player.isInitialized) player.release()
        super.onDestroy()
    }

    // ---- The screen ----

    private val dark = Color.rgb(16, 16, 18)
    private val panel = Color.rgb(28, 28, 31)
    private val line = Color.rgb(48, 48, 52)
    private val light = Color.rgb(235, 235, 240)
    private val dim = Color.rgb(150, 150, 158)

    private fun text(size: Float, colour: Int = light, bold: Boolean = false) = TextView(this).apply {
        textSize = size
        setTextColor(colour)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun button(label: String, filled: Boolean = false, colour: Int = ACCENT, onClick: () -> Unit) = text(14f, if (filled) Color.WHITE else colour, true).apply {
        text = label
        gravity = Gravity.CENTER
        setPadding(Ui.dp(context, 12), Ui.dp(context, 8), Ui.dp(context, 12), Ui.dp(context, 8))
        background = Ui.rounded(if (filled) colour else Color.argb(40, Color.red(colour), Color.green(colour), Color.blue(colour)), Ui.dp(context, 10).toFloat())
        setOnClickListener { onClick() }
    }

    private fun build() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(dark)
        }
        setContentView(root)
        Ui.fitSystemBars(this, root, lightBars = false)

        // Top bar: back, the title, and Finalize.
        root.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Ui.dp(context, 4), Ui.dp(context, 4), Ui.dp(context, 10), Ui.dp(context, 4))
            addView(text(26f).apply {
                text = "‹"
                gravity = Gravity.CENTER
                minWidth = Ui.dp(context, 44)
                setOnClickListener { finish() }
            })
            addView(LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(text(16f, bold = true).apply { text = "Review before finishing"; maxLines = 1 })
                addView(text(12f, dim).apply { text = draft.title; maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END })
            }, LinearLayout.LayoutParams(0, -2, 1f))
            addView(text(20f, dim).apply {
                text = "⋯"
                gravity = Gravity.CENTER
                minWidth = Ui.dp(context, 40)
                setOnClickListener { more() }
            })
            addView(button("Finalize", filled = true) { confirmFinalize() })
        })

        // The player, 16 by 9, with a chip saying what the copy does at this moment.
        val screen = layoutInflater.inflate(R.layout.review_player, root, false) as FrameLayout
        playerView = screen.findViewById(R.id.reviewPlayer)
        cover = screen.findViewById(R.id.reviewCover)
        chip = text(12f, Color.WHITE, true).apply {
            setPadding(Ui.dp(context, 10), Ui.dp(context, 4), Ui.dp(context, 10), Ui.dp(context, 4))
            visibility = View.GONE
        }
        screen.addView(chip, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply {
            leftMargin = Ui.dp(this@ReviewActivity, 10); topMargin = Ui.dp(this@ReviewActivity, 10)
        })
        screen.setOnClickListener { togglePlay() }
        val width = resources.displayMetrics.widthPixels
        root.addView(screen, LinearLayout.LayoutParams(-1, minOf(width * 9 / 16, resources.displayMetrics.heightPixels / 3)))

        // Playing: back 5 s, back a tenth, play, on a tenth, on 5 s, and the time.
        root.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Ui.dp(context, 8), Ui.dp(context, 6), Ui.dp(context, 12), 0)
            fun step(label: String, by: Long) = text(14f, light, true).apply {
                text = label
                gravity = Gravity.CENTER
                minWidth = Ui.dp(context, 44)
                minHeight = Ui.dp(context, 40)
                setOnClickListener { seek(player.currentPosition + by, play = false) }
            }
            addView(step("−5s", -5000))
            addView(step("−0.1", -100))
            playButton = text(18f, light, true).apply {
                text = "▶"
                gravity = Gravity.CENTER
                minWidth = Ui.dp(context, 52)
                setOnClickListener { togglePlay() }
            }
            addView(playButton)
            addView(step("+0.1", 100))
            addView(step("+5s", 5000))
            clock = text(13f, dim).apply { gravity = Gravity.END }
            addView(clock, LinearLayout.LayoutParams(0, -2, 1f))
        })

        overview = Overview()
        root.addView(overview, LinearLayout.LayoutParams(-1, Ui.dp(this, 34)).apply {
            leftMargin = Ui.dp(this@ReviewActivity, 12); rightMargin = Ui.dp(this@ReviewActivity, 12); topMargin = Ui.dp(this@ReviewActivity, 4)
        })

        // Shown as the copy will be, or as it is.
        modeRow = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Ui.dp(context, 12), Ui.dp(context, 8), Ui.dp(context, 12), Ui.dp(context, 4))
        }
        root.addView(modeRow)
        paintMode()

        val scroll = ScrollView(this)
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Ui.dp(context, 12), 0, Ui.dp(context, 12), Ui.dp(context, 40))
        }
        scroll.addView(body)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))

        // The one being checked: what it is, a close-up of the timeline to drag its edges on, and what can be done with it.
        editor = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = Ui.rounded(panel, Ui.dp(context, 14).toFloat())
            setPadding(Ui.dp(context, 14), Ui.dp(context, 12), Ui.dp(context, 14), Ui.dp(context, 12))
        }
        editorTitle = text(16f, bold = true)
        editorDetail = text(13f, dim)
        editorTimes = text(12.5f, dim).apply { setPadding(0, Ui.dp(context, 6), 0, 0) }
        zoom = Zoom()
        kindRow = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        editor.addView(editorTitle)
        editor.addView(editorDetail)
        editor.addView(zoom, LinearLayout.LayoutParams(-1, Ui.dp(this, 78)).apply { topMargin = Ui.dp(this@ReviewActivity, 10) })
        editor.addView(editorTimes)
        editor.addView(text(11.5f, dim).apply {
            text = "Drag the edges, or drag the middle to move it. Pause on the right frame and use Start here or End here."
            setPadding(0, Ui.dp(context, 2), 0, Ui.dp(context, 8))
        })
        editor.addView(LinearLayout(this).apply {
            addView(button("Start here") { edgeHere(start = true) }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(context, 8) })
            addView(button("End here") { edgeHere(start = false) }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(context, 8) })
            addView(button("Play it") { playSelected() }, LinearLayout.LayoutParams(0, -2, 1f))
        })
        editor.addView(kindRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = Ui.dp(this@ReviewActivity, 8) })
        body.addView(editor, LinearLayout.LayoutParams(-1, -2).apply { topMargin = Ui.dp(this@ReviewActivity, 6) })

        body.addView(LinearLayout(this).apply {
            setPadding(0, Ui.dp(context, 12), 0, 0)
            addView(button("+ Blur here") { add(Edit.Act.BLUR) }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(context, 8) })
            addView(button("+ Cut here", colour = CUT) { add(Edit.Act.CUT) }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(context, 8) })
            addView(button("+ Mute here", colour = MUTE) { add(Edit.Act.MUTE) }, LinearLayout.LayoutParams(0, -2, 1f))
        })

        counts = text(13f, dim).apply { setPadding(Ui.dp(context, 2), Ui.dp(context, 16), 0, Ui.dp(context, 6)) }
        body.addView(counts)
        list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = Ui.rounded(panel, Ui.dp(context, 14).toFloat())
        }
        body.addView(list)
    }

    private fun paintMode() {
        modeRow.removeAllViews()
        fun seg(label: String, on: Boolean, click: () -> Unit) = text(13f, if (on) Color.WHITE else dim, true).apply {
            text = label
            gravity = Gravity.CENTER
            setPadding(Ui.dp(context, 12), Ui.dp(context, 6), Ui.dp(context, 12), Ui.dp(context, 6))
            background = if (on) Ui.rounded(Color.rgb(60, 60, 66), Ui.dp(context, 8).toFloat()) else null
            setOnClickListener { click() }
        }
        modeRow.addView(LinearLayout(this).apply {
            background = Ui.rounded(panel, Ui.dp(context, 10).toFloat())
            setPadding(Ui.dp(context, 3), Ui.dp(context, 3), Ui.dp(context, 3), Ui.dp(context, 3))
            addView(seg("As the copy will be", preview) { preview = true; paintMode() })
            addView(seg("Show everything", !preview) {
                AlertDialog.Builder(this@ReviewActivity).setTitle("Show everything?")
                    .setMessage("The video plays as it is, with nothing blurred, cut or muted, so you can see exactly where each moment starts and ends. " +
                        "What will be taken out is marked on the video.")
                    .setPositiveButton("Show everything") { _, _ -> preview = false; paintMode() }
                    .setNegativeButton("Cancel", null).show()
            })
        })
    }

    // ---- The list ----

    private fun showList() {
        list.removeAllViews()
        val scenes = edits.count { it.isScene }
        val words = edits.size - scenes
        val unchecked = edits.count { it.isScene && !it.checked }
        counts.text = "$scenes ${if (scenes == 1) "scene" else "scenes"}" + (if (unchecked > 0) " · $unchecked not checked yet" else " · all checked") +
            " · $words ${if (words == 1) "word" else "words"} muted"
        val shown = edits.filter { showWords || it.isScene }.sortedBy { it.startMs }
        if (shown.isEmpty()) list.addView(text(14f, dim).apply {
            text = if (showWords) "Nothing to take out. Add a blur or cut where you want one." else "No scenes are being taken out. Add a blur or cut where you want one."
            setPadding(Ui.dp(context, 16), Ui.dp(context, 16), Ui.dp(context, 16), Ui.dp(context, 16))
        })
        shown.forEachIndexed { i, e ->
            if (i > 0) list.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(-1, 1))
            list.addView(row(e))
        }
        list.addView(View(this).apply { setBackgroundColor(line) }, LinearLayout.LayoutParams(-1, 1))
        list.addView(text(14f, ACCENT, true).apply {
            text = if (showWords) "Hide the muted words" else "Show the muted words ($words)"
            setPadding(Ui.dp(context, 16), Ui.dp(context, 14), Ui.dp(context, 16), Ui.dp(context, 14))
            setOnClickListener { showWords = !showWords; showList() }
        })
        overview.invalidate()
    }

    private fun row(e: Edit) = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(Ui.dp(context, 14), Ui.dp(context, 10), Ui.dp(context, 14), Ui.dp(context, 10))
        if (e.id == selectedId) setBackgroundColor(Color.rgb(40, 40, 46))
        addView(text(13f, dim).apply {
            text = stamp(e.startMs)
            minWidth = Ui.dp(context, 62)
        })
        addView(LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            addView(LinearLayout(context).apply {
                gravity = Gravity.CENTER_VERTICAL
                addView(text(10.5f, Color.WHITE, true).apply {
                    text = Review.word(e.action).uppercase()
                    background = Ui.rounded(colourOf(e.action), Ui.dp(context, 5).toFloat())
                    setPadding(Ui.dp(context, 6), Ui.dp(context, 1), Ui.dp(context, 6), Ui.dp(context, 1))
                })
                addView(text(14.5f, bold = true).apply {
                    text = if (e.isScene) e.what else "“${e.what}”"
                    maxLines = 1
                    ellipsize = android.text.TextUtils.TruncateAt.END
                    setPadding(Ui.dp(context, 8), 0, 0, 0)
                }, LinearLayout.LayoutParams(0, -2, 1f))
            })
            val sub = listOfNotNull(e.detail.takeIf { it.isNotEmpty() }, "${seconds(e.lengthMs)}" + (if (e.source.isNotEmpty()) " · ${e.source}" else "")).joinToString(" · ")
            addView(text(12f, dim).apply { text = sub; maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END })
        }, LinearLayout.LayoutParams(0, -2, 1f))
        addView(text(16f, if (e.checked) ACCENT else line, true).apply {
            text = "✓"
            setPadding(Ui.dp(context, 10), 0, 0, 0)
        })
        foreground = Ui.ripple(context)
        setOnClickListener { select(e.id, seek = true) }
    }

    // ---- The one being checked ----

    private fun selected(): Edit? = edits.firstOrNull { it.id == selectedId }

    /** Picks [id] to check; with [seek], plays from two seconds before it, as the copy will be. */
    private fun select(id: Int, seek: Boolean) {
        selectedId = id
        val e = selected()
        editor.visibility = if (e == null) View.GONE else View.VISIBLE
        if (e != null) {
            zoom.frame(e)
            paintEditor()
            if (seek) {
                preview = true
                paintMode()
                stopAt = e.endMs + 1500
                seek(e.startMs - 2000, play = true)
            }
        }
        showList()
    }

    private fun paintEditor() {
        val e = selected() ?: return
        editorTitle.text = Review.word(e.action) + " · " + (if (e.isScene) e.what else "“${e.what}”")
        editorDetail.text = e.detail
        editorDetail.visibility = if (e.detail.isEmpty()) View.GONE else View.VISIBLE
        editorTimes.text = "From ${stamp(e.startMs, tenths = true)} to ${stamp(e.endMs, tenths = true)} · ${seconds(e.lengthMs)}"
        kindRow.removeAllViews()
        if (e.isScene) {
            kindRow.addView(button(if (e.action == Edit.Act.BLUR) "Cut it instead" else "Blur it instead", colour = if (e.action == Edit.Act.BLUR) CUT else BLUR) {
                change(e.copy(action = if (e.action == Edit.Act.BLUR) Edit.Act.CUT else Edit.Act.BLUR))
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(this@ReviewActivity, 8) })
        }
        kindRow.addView(button("Keep it in", colour = dim) { keepIn(e) }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = Ui.dp(this@ReviewActivity, 8) })
        kindRow.addView(button(if (e.checked) "✓ Checked" else "✓ Looks right", filled = !e.checked) { looksRight(e) }, LinearLayout.LayoutParams(0, -2, 1.2f))
        zoom.invalidate()
    }

    private fun change(edit: Edit, save: Boolean = true) {
        val i = edits.indexOfFirst { it.id == edit.id }
        if (i < 0) return
        edits[i] = edit
        paintEditor()
        overview.invalidate()
        if (save) { draft.save(edits); showList() }
    }

    private fun edgeHere(start: Boolean) {
        val e = selected() ?: return
        val at = player.currentPosition
        change(if (start) Review.moveStart(e, at) else Review.moveEnd(e, at, durationMs))
        zoom.frame(selected()!!)
    }

    private fun playSelected() {
        val e = selected() ?: return
        stopAt = e.endMs + 1500
        seek(e.startMs - 2000, play = true)
    }

    private fun keepIn(e: Edit) {
        edits.removeAll { it.id == e.id }
        draft.save(edits)
        val next = edits.filter { it.isScene && !it.checked && it.startMs > e.startMs }.minByOrNull { it.startMs }
        select(next?.id ?: -1, seek = false)
        // One tap brings it back.
        AlertDialog.Builder(this).setMessage("${Review.word(e.action)} removed: this part stays in the copy.")
            .setPositiveButton("OK", null)
            .setNegativeButton("Undo") { _, _ -> edits.add(e); draft.save(edits); select(e.id, seek = false) }.show()
    }

    private fun looksRight(e: Edit) {
        change(e.copy(checked = true))
        val next = edits.filter { it.isScene && !it.checked }.minByOrNull { if (it.startMs >= e.startMs) it.startMs else it.startMs + durationMs }
        if (next != null) select(next.id, seek = true) else { Ui.toast(this, "Every scene is checked. Finalize when you are ready."); showList() }
    }

    private fun add(action: Edit.Act) {
        val e = Review.added(edits, player.currentPosition, durationMs, action, if (action == Edit.Act.MUTE) 1000 else 3000)
        edits.add(e)
        draft.save(edits)
        player.pause()
        select(e.id, seek = false)
        Ui.toast(this, "Added. Drag its edges to fit the moment.")
    }

    // ---- Finishing ----

    private fun confirmFinalize() {
        val plan = Review.plan(durationMs, edits)
        val unchecked = edits.count { it.isScene && !it.checked }
        AlertDialog.Builder(this).setTitle("Make the clean copy?")
            .setMessage(plan.summary() + "." + (if (unchecked > 0) "\n\n$unchecked ${if (unchecked == 1) "scene has" else "scenes have"} not been checked yet." else "") +
                "\n\nThe copy is written as you left it. You can still Superclean the movie again later.")
            .setPositiveButton("Finalize") { _, _ ->
                draft.save(edits)
                player.pause()
                TvService.finish(this, draft)
                Ui.toast(this, "Making the clean copy of ${draft.title}")
                startActivity(Intent(this, TvActivity::class.java))
                finish()
            }
            .setNegativeButton("Keep reviewing", null).show()
    }

    private fun more() {
        AlertDialog.Builder(this).setItems(arrayOf("Mark every scene as checked", "Throw this Superclean away")) { _, which ->
            when (which) {
                0 -> { edits.replaceAll { it.copy(checked = true) }; draft.save(edits); showList(); paintEditor() }
                1 -> AlertDialog.Builder(this).setTitle("Throw it away?")
                    .setMessage("The download and everything found are deleted, and no copy is made.")
                    .setPositiveButton("Throw away") { _, _ -> player.pause(); draft.delete(); TvState.changed(); finish() }
                    .setNegativeButton("Cancel", null).show()
            }
        }.show()
    }

    // ---- Playing, shown as the copy will be ----

    private fun togglePlay() {
        if (player.isPlaying) player.pause() else { stopAt = -1; player.play() }
    }

    private fun seek(ms: Long, play: Boolean) {
        player.seekTo(ms.coerceIn(0, maxOf(0, durationMs - 1)))
        if (play) player.play() else player.pause()
    }

    private val tick = object : Runnable {
        override fun run() {
            val at = player.currentPosition
            if (stopAt >= 0 && at >= stopAt && player.isPlaying) { player.pause(); stopAt = -1 }
            val here = edits.filter { at >= it.startMs && at < it.endMs }
            val cut = here.firstOrNull { it.action == Edit.Act.CUT }
            val blur = here.any { it.action == Edit.Act.BLUR }
            val mute = here.any { it.action == Edit.Act.MUTE }
            val live = preview && !dragging
            // As the copy will be: a cut is jumped over, a blur blurs, a silence is silent.
            if (live && cut != null && player.isPlaying) player.seekTo(minOf(cut.endMs, durationMs - 1))
            val hide = live && blur
            if (hide != hidden) { hidden = hide; playerView.videoSurfaceView?.let { Ui.setHidden(it, cover, hide) } }
            val quiet = live && (mute || cut != null)
            if (quiet != muted) { muted = quiet; player.volume = if (quiet) 0f else 1f }
            val label = when {
                cut != null -> if (live) "CUT · skipped in the copy" else "WILL BE CUT"
                blur -> if (live) "BLURRED in the copy" else "WILL BE BLURRED"
                mute -> if (live) "MUTED in the copy" else "WILL BE MUTED"
                else -> null
            }
            chip.visibility = if (label == null) View.GONE else View.VISIBLE
            if (label != null) {
                chip.text = label
                chip.background = Ui.rounded(colourOf(cut?.action ?: if (blur) Edit.Act.BLUR else Edit.Act.MUTE), Ui.dp(this@ReviewActivity, 7).toFloat())
            }
            clock.text = stamp(at, tenths = true) + " / " + stamp(durationMs)
            overview.invalidate()
            zoom.invalidate()
            ui.postDelayed(this, 40)
        }
    }

    // ---- The whole film, with every edit marked ----

    private inner class Overview : View(this@ReviewActivity) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val rect = RectF()

        override fun onDraw(canvas: Canvas) {
            val w = width.toFloat()
            val h = height.toFloat()
            if (durationMs <= 0) return
            paint.color = panel
            rect.set(0f, h * 0.2f, w, h * 0.8f)
            canvas.drawRoundRect(rect, h * 0.15f, h * 0.15f, paint)
            fun x(t: Long) = (t.toFloat() / durationMs * w).coerceIn(0f, w)
            for (e in edits) {
                paint.color = colourOf(e.action)
                val top = if (e.action == Edit.Act.MUTE) h * 0.62f else h * 0.2f
                rect.set(x(e.startMs), top, maxOf(x(e.endMs), x(e.startMs) + 3f), h * 0.8f)
                canvas.drawRect(rect, paint)
            }
            selected()?.let { e ->
                paint.style = Paint.Style.STROKE
                paint.strokeWidth = 3f
                paint.color = Color.WHITE
                rect.set(x(e.startMs) - 3, h * 0.08f, maxOf(x(e.endMs), x(e.startMs) + 3f) + 3, h * 0.92f)
                canvas.drawRect(rect, paint)
                paint.style = Paint.Style.FILL
            }
            paint.color = Color.WHITE
            val p = x(player.currentPosition)
            canvas.drawRect(p - 1.5f, 0f, p + 1.5f, h, paint)
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            if (event.action == MotionEvent.ACTION_DOWN) parent.requestDisallowInterceptTouchEvent(true)
            if (event.action == MotionEvent.ACTION_DOWN || event.action == MotionEvent.ACTION_MOVE) {
                stopAt = -1
                seek((event.x / width * durationMs).toLong(), play = false)
            }
            if (event.action == MotionEvent.ACTION_UP) {
                // Tapping on an edit picks it.
                val t = (event.x / width * durationMs).toLong()
                val slop = durationMs / 200
                edits.filter { (showWords || it.isScene) && t >= it.startMs - slop && t <= it.endMs + slop }.minByOrNull { it.lengthMs }
                    ?.let { if (it.id != selectedId) select(it.id, seek = false) }
            }
            return true
        }
    }

    // ---- A close-up of the timeline around the one being checked, to drag its edges on ----

    private inner class Zoom : View(this@ReviewActivity) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = Ui.dp(this@ReviewActivity, 10).toFloat() }
        private val rect = RectF()
        private var from = 0L
        private var to = 10_000L
        private var grab = 0 // 1: start, 2: end, 3: the whole of it, 4: the playhead
        private var grabAt = 0L
        private var grabbed: Edit? = null

        /** Frames the view around [e]: the edit with room either side to see where the moment really starts and ends. */
        fun frame(e: Edit) {
            val pad = maxOf(3000L, e.lengthMs / 2)
            from = maxOf(0, e.startMs - pad)
            to = minOf(durationMs, e.endMs + pad)
            if (to - from < 6000) to = minOf(durationMs, from + 6000)
            invalidate()
        }

        private fun x(t: Long) = (t - from).toFloat() / maxOf(1, to - from) * width
        private fun t(x: Float) = from + (x / width * (to - from)).toLong()

        override fun onDraw(canvas: Canvas) {
            val e = selected() ?: return
            val w = width.toFloat()
            val h = height.toFloat()
            val top = h * 0.30f
            val bottom = h * 0.92f
            paint.color = Color.rgb(40, 40, 44)
            rect.set(0f, top, w, bottom)
            canvas.drawRoundRect(rect, 10f, 10f, paint)
            // A mark every second, a taller one every five, with the time.
            paint.color = Color.rgb(90, 90, 98)
            var s = (from / 1000 + 1) * 1000
            while (s < to) {
                val xs = x(s)
                val tall = s % 5000 == 0L
                canvas.drawRect(xs - 0.75f, if (tall) top - h * 0.12f else top - h * 0.05f, xs + 0.75f, top, paint)
                if (tall) {
                    paint.color = dim
                    canvas.drawText(stamp(s), xs + 4, top - h * 0.14f, paint)
                    paint.color = Color.rgb(90, 90, 98)
                }
                s += 1000
            }
            // Other edits nearby, faint.
            for (o in edits) if (o.id != e.id && o.endMs > from && o.startMs < to) {
                paint.color = Color.argb(70, Color.red(colourOf(o.action)), Color.green(colourOf(o.action)), Color.blue(colourOf(o.action)))
                rect.set(x(o.startMs), top, x(o.endMs), bottom)
                canvas.drawRect(rect, paint)
            }
            // This one, with a handle at each end.
            val c = colourOf(e.action)
            paint.color = Color.argb(120, Color.red(c), Color.green(c), Color.blue(c))
            rect.set(x(e.startMs), top, x(e.endMs), bottom)
            canvas.drawRect(rect, paint)
            paint.color = c
            val hw = Ui.dp(this@ReviewActivity, 6).toFloat()
            for (edge in listOf(x(e.startMs), x(e.endMs))) {
                rect.set(edge - hw / 2, top - h * 0.06f, edge + hw / 2, bottom + h * 0.06f)
                canvas.drawRoundRect(rect, hw / 2, hw / 2, paint)
            }
            paint.color = Color.WHITE
            for (edge in listOf(x(e.startMs), x(e.endMs))) canvas.drawRect(edge - 1f, top + (bottom - top) * 0.35f, edge + 1f, bottom - (bottom - top) * 0.35f, paint)
            // Where the video is.
            val p = x(player.currentPosition)
            if (p in 0f..w) canvas.drawRect(p - 1.5f, top - h * 0.2f, p + 1.5f, h, paint)
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            val e = selected() ?: return false
            val at = t(event.x).coerceIn(0, durationMs)
            val near = Ui.dp(this@ReviewActivity, 22)
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    parent.requestDisallowInterceptTouchEvent(true)
                    player.pause()
                    stopAt = -1
                    grab = when {
                        Math.abs(event.x - x(e.startMs)) <= near && Math.abs(event.x - x(e.startMs)) <= Math.abs(event.x - x(e.endMs)) -> 1
                        Math.abs(event.x - x(e.endMs)) <= near -> 2
                        event.x > x(e.startMs) && event.x < x(e.endMs) -> 3
                        else -> 4
                    }
                    grabAt = at
                    grabbed = e
                    dragging = grab != 4
                    if (grab == 4) seek(at, play = false)
                }
                MotionEvent.ACTION_MOVE -> {
                    val snapped = at / 100 * 100
                    val start = grabbed ?: e
                    when (grab) {
                        1 -> { val moved = Review.moveStart(start, snapped); change(moved, save = false); seek(moved.startMs, play = false) }
                        2 -> { val moved = Review.moveEnd(start, snapped, durationMs); change(moved, save = false); seek(moved.endMs, play = false) }
                        3 -> { val moved = Review.shift(start, (at - grabAt) / 100 * 100, durationMs); change(moved, save = false); seek(moved.startMs, play = false) }
                        4 -> seek(at, play = false)
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    dragging = false
                    if (grab in 1..3) {
                        draft.save(edits)
                        showList()
                        // Room to see past an edge that was dragged out of view.
                        selected()?.let { if (it.startMs < from + 500 || it.endMs > to - 500) frame(it) }
                    }
                    grab = 0
                }
            }
            return true
        }
    }

    // ---- Small helpers ----

    private fun colourOf(action: Edit.Act) = when (action) {
        Edit.Act.BLUR -> BLUR
        Edit.Act.CUT -> CUT
        Edit.Act.MUTE -> MUTE
    }

    private fun seconds(ms: Long): String = if (ms < 10_000) String.format(java.util.Locale.US, "%.1f s", ms / 1000.0) else "${(ms + 500) / 1000} s"

    private fun stamp(ms: Long, tenths: Boolean = false): String {
        val s = maxOf(0, ms) / 1000
        val base = if (s >= 3600) String.format(java.util.Locale.US, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
        else String.format(java.util.Locale.US, "%d:%02d", s / 60, s % 60)
        return if (tenths) base + "." + (maxOf(0, ms) % 1000) / 100 else base
    }

    companion object {
        private const val EXTRA_DRAFT = "draft"
        private val ACCENT = Color.rgb(34, 181, 115)
        private val BLUR = Color.rgb(232, 154, 44)
        private val CUT = Color.rgb(214, 69, 65)
        private val MUTE = Color.rgb(61, 139, 253)

        fun intent(ctx: Context, draft: Draft): Intent = Intent(ctx, ReviewActivity::class.java).putExtra(EXTRA_DRAFT, draft.dir.name)
    }
}
