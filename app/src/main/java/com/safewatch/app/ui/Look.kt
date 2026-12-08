package com.safewatch.app.ui

import android.content.Context
import android.content.res.Configuration
import com.safewatch.app.data.Prefs

/**
 * The viewer's look choices that reach across the whole app: how round the corners are, how large the text is,
 * and whether things move with springs and glides or calmly.
 */
object Look {
    @Volatile var cornerScale = 1f
        private set
    @Volatile var calm = false
        private set

    private val CORNERS = floatArrayOf(1f, 0.55f, 0.2f)
    private val TEXT = floatArrayOf(0.9f, 1f, 1.15f)

    fun load(ctx: Context) {
        cornerScale = CORNERS[Prefs.corners(ctx).coerceIn(0, 2)]
        calm = Prefs.motion(ctx) == 1
    }

    /** An animation's length, shorter when motion is calm. */
    fun ms(ms: Long): Long = if (calm) ms * 3 / 5 else ms

    /** A screen's starting point, with the chosen text size. Each screen passes its context through this as it opens. */
    fun wrap(base: Context): Context {
        val scale = TEXT[Prefs.textSize(base).coerceIn(0, 2)]
        if (scale == 1f) return base
        val config = Configuration(base.resources.configuration)
        config.fontScale = config.fontScale * scale
        return base.createConfigurationContext(config)
    }
}
