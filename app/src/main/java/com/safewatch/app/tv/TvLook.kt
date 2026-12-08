package com.safewatch.app.tv

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Shader
import android.view.View
import android.view.animation.LinearInterpolator
import com.safewatch.app.data.Prefs
import kotlin.math.cos
import kotlin.math.sin

/** edenOS's looks for the TV: a theme (the colours and the light behind the row) and how the app tiles look. */
object TvLook {
    class Theme(
        val id: String,
        val name: String,
        /** The background, top to bottom. */
        val top: Int,
        val bottom: Int,
        /** Soft lights that drift slowly behind everything, if the viewer lets the background move. */
        val lights: IntArray,
        /** The glow behind the row when it does not take the picked app's colour. */
        val glow: Int,
        val light: Boolean = false,
    ) {
        val text: Int get() = if (light) Color.parseColor("#1C211E") else Color.WHITE
        fun textDim(alpha: Int): Int = Color.argb(alpha, Color.red(text), Color.green(text), Color.blue(text))
        /** The outline round the picked tile. */
        val ring: Int get() = if (light) Color.parseColor("#1C211E") else Color.WHITE
    }

    val themes = listOf(
        Theme("eden", "Eden", c("#0B1410"), c("#040706"), intArrayOf(c("#1E6B48"), c("#7A6420")), c("#2F5A44")),
        Theme("midnight", "Midnight", c("#050507"), c("#000000"), intArrayOf(c("#1A1D2A")), c("#2A2E3E")),
        Theme("aurora", "Aurora", c("#070B16"), c("#03040A"), intArrayOf(c("#1B8A78"), c("#5B3FA8"), c("#2A6FD0")), c("#2B6E8E")),
        Theme("sunset", "Sunset", c("#1E0E18"), c("#0A0509"), intArrayOf(c("#C2552B"), c("#8E2F6B"), c("#D18A2E")), c("#A0453E")),
        Theme("ocean", "Ocean", c("#04172A"), c("#020A13"), intArrayOf(c("#0E6C9C"), c("#127A7A")), c("#1F5F8A")),
        Theme("daylight", "Daylight", c("#F4F1E8"), c("#E2DDCF"), intArrayOf(c("#F2D9A6"), c("#BFDCCB")), c("#D9C9A0"), light = true),
    )

    fun theme(ctx: Context): Theme = themes.firstOrNull { it.id == Prefs.tvTheme(ctx) } ?: themes[0]

    /** The size of an app tile, in dp, for each choice. */
    fun tileDp(ctx: Context): Int = intArrayOf(120, 150, 180)[Prefs.tvTileSize(ctx).coerceIn(0, 2)]

    /** How round a tile's corners are, as a share of its size. */
    fun cornerShare(ctx: Context): Float = floatArrayOf(0.23f, 0.5f, 0.06f)[Prefs.tvTileShape(ctx).coerceIn(0, 2)]

    private fun c(hex: String) = Color.parseColor(hex)

    /**
     * The background: the theme's colours from top to bottom, with its soft lights drifting slowly across, a full
     * circle every minute or so. Drawn by hand, so it stays light on the phone's work.
     */
    class Backdrop(context: Context, private val theme: Theme, moving: Boolean) : View(context) {
        private val wash = Paint()
        private var phase = 0f
        private val drift: ValueAnimator? = if (!moving || theme.lights.isEmpty()) null else ValueAnimator.ofFloat(0f, (Math.PI * 2).toFloat()).apply {
            duration = 70_000
            repeatCount = ValueAnimator.INFINITE
            interpolator = LinearInterpolator()
            addUpdateListener { phase = it.animatedValue as Float; invalidate() }
        }

        /** One soft light per colour, made once and moved about by the canvas rather than made again each frame. */
        private var glows: List<Paint> = emptyList()
        private var radius = 0f

        override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
            wash.shader = LinearGradient(0f, 0f, 0f, h.toFloat(), theme.top, theme.bottom, Shader.TileMode.CLAMP)
            radius = maxOf(w, h) * 0.42f
            val strength = if (theme.light) 150 else 70
            glows = theme.lights.map { colour ->
                Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    shader = RadialGradient(0f, 0f, radius.coerceAtLeast(1f),
                        Color.argb(strength, Color.red(colour), Color.green(colour), Color.blue(colour)), Color.TRANSPARENT, Shader.TileMode.CLAMP)
                }
            }
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            drift?.start()
        }

        override fun onDetachedFromWindow() {
            drift?.cancel()
            super.onDetachedFromWindow()
        }

        override fun onDraw(canvas: Canvas) {
            val w = width.toFloat()
            val h = height.toFloat()
            canvas.drawRect(0f, 0f, w, h, wash)
            glows.forEachIndexed { i, glow ->
                // Each light wanders on its own slow loop.
                val a = phase + i * 2.1f
                val x = w * (0.5f + 0.32f * cos(a + i))
                val y = h * (0.45f + 0.25f * sin(a * (1 + i * 0.3f)))
                canvas.save()
                canvas.translate(x, y)
                canvas.drawCircle(0f, 0f, radius, glow)
                canvas.restore()
            }
        }
    }
}
