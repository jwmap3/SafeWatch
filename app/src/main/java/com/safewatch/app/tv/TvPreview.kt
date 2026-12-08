package com.safewatch.app.tv

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.widget.FrameLayout
import com.safewatch.app.ui.Look
import com.safewatch.app.ui.Ui
import kotlin.math.abs

/**
 * edenTV's home as the TV would show it, drawn small on the phone so a look can be tried before it is on the TV.
 * It is the real TV home, laid out at a TV's size and shrunk to fit: swipe across it to move along the row, swipe
 * up to go back, and tap to open a row such as Scrubbed Movies.
 */
class TvPreview(context: Context) : FrameLayout(context) {
    private var home: TvHome? = null
    private val tvWidth = Ui.dp(context, 960)
    private val tvHeight = Ui.dp(context, 540)
    private val step = Ui.dp(context, 46).toFloat()
    private val slop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
    private var downX = 0f
    private var downY = 0f
    private var anchorX = 0f
    private var moved = false

    init {
        background = Ui.rounded(Color.BLACK, Ui.dp(context, 16).toFloat())
        clipToOutline = true
        clipChildren = true
        // A thin bezel, so it reads as a screen.
        foreground = GradientDrawable().apply {
            cornerRadius = Ui.dp(context, 16) * Look.cornerScale
            setStroke(Ui.dp(context, 3), Color.parseColor("#2A2F2C"))
        }
        contentDescription = "edenTV preview"
        refresh()
    }

    /** Draws the home again with the current look. */
    fun refresh() {
        home?.let { removeView(it) }
        val view = TvHome(context, preview = true) { Ui.toast(context, "That opens on the TV") }
        view.pivotX = 0f
        view.pivotY = 0f
        addView(view, LayoutParams(tvWidth, tvHeight))
        home = view
        requestLayout()
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val w = MeasureSpec.getSize(widthMeasureSpec)
        super.onMeasure(widthMeasureSpec, MeasureSpec.makeMeasureSpec(w * 9 / 16, MeasureSpec.EXACTLY))
        val scale = w.toFloat() / tvWidth
        home?.scaleX = scale
        home?.scaleY = scale
    }

    override fun onInterceptTouchEvent(ev: MotionEvent): Boolean = true

    override fun onTouchEvent(e: MotionEvent): Boolean {
        val view = home ?: return false
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downX = e.x; downY = e.y; anchorX = e.x; moved = false
                parent?.requestDisallowInterceptTouchEvent(true)
            }
            MotionEvent.ACTION_MOVE -> {
                if (abs(e.x - downX) > slop || abs(e.y - downY) > slop) moved = true
                // Finger to the left moves along to the right, as on a touchpad.
                while (anchorX - e.x > step) { anchorX -= step; view.move(KeyEvent.KEYCODE_DPAD_RIGHT) }
                while (e.x - anchorX > step) { anchorX += step; view.move(KeyEvent.KEYCODE_DPAD_LEFT) }
            }
            MotionEvent.ACTION_UP -> {
                parent?.requestDisallowInterceptTouchEvent(false)
                if (!moved) view.choose()
                else if (downY - e.y > step && abs(e.x - downX) < step) view.back()
            }
            MotionEvent.ACTION_CANCEL -> parent?.requestDisallowInterceptTouchEvent(false)
        }
        return true
    }
}
