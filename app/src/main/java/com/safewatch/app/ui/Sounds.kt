package com.safewatch.app.ui

import android.content.Context
import android.media.AudioAttributes
import android.media.SoundPool
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.safewatch.app.R
import com.safewatch.app.data.Prefs

/**
 * Short, quiet sounds for taps, moving along a row, switches, opening and closing, playback and a scrubbed movie
 * being ready. There are a few sets to choose from in Settings, all made for this app (tools/make-sounds.py makes
 * the newer ones). The "Starship" set stays hidden until the name on the home screen is tapped seven times.
 * A gentle tick of vibration can go with them.
 */
object Sounds {
    const val TAP = 0
    const val OPEN = 1
    const val PLAY = 2
    const val MOVE = 3
    const val TOGGLE = 4
    const val BACK = 5
    const val DONE = 6

    /** A set of sounds, in the order TAP, OPEN, PLAY, MOVE, TOGGLE, BACK, DONE. Older sets have only the first three. */
    class Pack(val id: String, val name: String, val files: IntArray, val hidden: Boolean = false)

    val packs = listOf(
        Pack("off", "Off", intArrayOf()),
        Pack("eden", "Eden", intArrayOf(R.raw.eden_tap, R.raw.eden_open, R.raw.eden_play, R.raw.eden_move, R.raw.eden_toggle, R.raw.eden_back, R.raw.eden_done)),
        Pack("pebble", "Pebble", intArrayOf(R.raw.pebble_tap, R.raw.pebble_open, R.raw.pebble_play, R.raw.pebble_move, R.raw.pebble_toggle, R.raw.pebble_back, R.raw.pebble_done)),
        Pack("breeze", "Breeze", intArrayOf(R.raw.breeze_tap, R.raw.breeze_open, R.raw.breeze_play, R.raw.breeze_move, R.raw.breeze_toggle, R.raw.breeze_back, R.raw.breeze_done)),
        Pack("glass", "Glass", intArrayOf(R.raw.glass_tap, R.raw.glass_open, R.raw.glass_play)),
        Pack("arcade", "Arcade", intArrayOf(R.raw.arcade_tap, R.raw.arcade_open, R.raw.arcade_play)),
        Pack("starship", "Starship", intArrayOf(R.raw.starship_tap, R.raw.starship_open, R.raw.starship_play), hidden = true),
    )

    /** The set that plays for an old choice that is no longer offered. */
    fun current(ctx: Context): Pack {
        val id = Prefs.soundPack(ctx).let { if (it == "soft") "eden" else it }
        return packs.firstOrNull { it.id == id } ?: packs[1]
    }

    fun available(ctx: Context): List<Pack> = packs.filter { !it.hidden || Prefs.starshipUnlocked(ctx) }

    private var pool: SoundPool? = null
    private var loadedPack = ""
    private var ids = IntArray(0)

    /** Sounds for small, frequent things (taps, moves, switches), which can be turned off on their own. */
    private fun small(which: Int) = which == TAP || which == MOVE || which == TOGGLE

    private var lastAt = 0L

    @Synchronized
    fun play(ctx: Context, which: Int) {
        // Two sounds on top of each other (a tap that opens a sheet) would be too much: the second is left out.
        val now = android.os.SystemClock.uptimeMillis()
        if (which != PLAY && which != DONE && now - lastAt < 140) return
        lastAt = now
        if (Prefs.haptics(ctx) && which != PLAY) tick(ctx, which)
        val pack = current(ctx)
        if (pack.files.isEmpty()) return
        if (small(which) && !Prefs.smallSounds(ctx)) return
        // Older sets: a move or switch sounds like a tap, going back like a tap, a finished movie like opening.
        val slot = when {
            which < pack.files.size -> which
            which == DONE -> OPEN
            else -> TAP
        }
        // A move along a row is quieter than a tap in every set.
        val volume = Prefs.soundVolume(ctx) / 100f * (if (which == MOVE && pack.files.size <= MOVE) 0.45f else 1f)
        if (loadedPack != pack.id) {
            pool?.release()
            val fresh = SoundPool.Builder()
                .setMaxStreams(3)
                .setAudioAttributes(AudioAttributes.Builder()
                    // Played with the media volume, which is up while watching, not the system volume, which is often off.
                    .setUsage(AudioAttributes.USAGE_GAME)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build())
                .build()
            ids = IntArray(pack.files.size) { fresh.load(ctx.applicationContext, pack.files[it], 1) }
            pool = fresh
            loadedPack = pack.id
            // A sound cannot play until it has loaded, so the one asked for plays as soon as it is ready.
            val wanted = ids.getOrNull(slot)
            fresh.setOnLoadCompleteListener { p, id, status -> if (status == 0 && id == wanted && volume > 0f) p.play(id, volume, volume, 1, 0, 1f) }
            return
        }
        if (volume > 0f) ids.getOrNull(slot)?.let { pool?.play(it, volume, volume, 1, 0, 1f) }
    }

    /** A brief, light vibration: a tick for taps and moves, a little heavier for opening and a finished movie. */
    private fun tick(ctx: Context, which: Int) {
        try {
            val vibrator = if (Build.VERSION.SDK_INT >= 31) ctx.getSystemService(VibratorManager::class.java)?.defaultVibrator
                else @Suppress("DEPRECATION") ctx.getSystemService(Vibrator::class.java)
            if (vibrator == null || !vibrator.hasVibrator()) return
            val effect = if (Build.VERSION.SDK_INT >= 29) VibrationEffect.createPredefined(
                when (which) {
                    OPEN, DONE -> VibrationEffect.EFFECT_CLICK
                    else -> VibrationEffect.EFFECT_TICK
                })
            else VibrationEffect.createOneShot(if (which == OPEN || which == DONE) 14 else 8, 60)
            vibrator.vibrate(effect)
        } catch (e: Exception) {
            // No vibration on this device.
        }
    }
}
