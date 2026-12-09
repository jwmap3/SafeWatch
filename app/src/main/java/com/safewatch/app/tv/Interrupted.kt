package com.safewatch.app.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.media3.common.util.UnstableApi
import com.safewatch.app.R

/**
 * Tells the viewer when a Superclean or clean copy stops before it is finished: with a notice that makes a sound
 * (unlike the quiet one that shows progress), the reason, and a button to start it again. The copy being made is
 * written down as it starts, so even if Android ends the app part way, the notice comes when the app next opens.
 */
@UnstableApi
object Interrupted {
    private const val PREFS = "making"
    private const val NOTE_ID = 11

    fun started(ctx: Context, source: CleanSource, replaces: String?) {
        prefs(ctx).edit().putString("title", source.title).putString("source", source.toJson()).putString("replaces", replaces).apply()
    }

    fun finished(ctx: Context) {
        prefs(ctx).edit().clear().apply()
    }

    /** The copy being made stopped for [why]. */
    fun tell(ctx: Context, title: String, why: String, source: CleanSource?, replaces: String?) =
        notify(ctx, title, why, source?.toJson(), replaces)

    /** The copy written down as being made stopped for [why]. */
    fun tellSaved(ctx: Context, why: String) {
        val p = prefs(ctx)
        val title = p.getString("title", null) ?: return
        notify(ctx, title, why, p.getString("source", null), p.getString("replaces", null))
    }

    /**
     * When the app opens: if a copy was being made when it last closed, Android ended it part way. Says so, once,
     * and keeps the reason on the TV screen and Home as for any copy that could not be made.
     */
    fun checkOnStart(ctx: Context) {
        val p = prefs(ctx)
        val title = p.getString("title", null) ?: return
        val why = "edenOS was closed by the phone before it finished, so this was not made. Tap Try again to start over."
        TvState.rememberFailure(ctx, title, why)
        notify(ctx, title, why, p.getString("source", null), p.getString("replaces", null))
        finished(ctx)
    }

    private fun notify(ctx: Context, title: String, why: String, sourceJson: String?, replaces: String?) {
        val manager = ctx.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL) == null) {
            manager.createNotificationChannel(NotificationChannel(CHANNEL, "When a Superclean stops", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Tells you when a Superclean or clean copy stops before it is finished."
            })
        }
        val open = PendingIntent.getActivity(ctx, 21, Intent(ctx, TvActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val builder = Notification.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_cast)
            .setContentTitle("Superclean stopped: $title")
            .setContentText(why)
            .setStyle(Notification.BigTextStyle().bigText(why))
            .setAutoCancel(true)
            .setContentIntent(open)
        if (sourceJson != null) {
            val again = TvService.retryIntent(ctx, sourceJson, replaces)
            val pending = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) PendingIntent.getForegroundService(ctx, 22, again, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
                else PendingIntent.getService(ctx, 22, again, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            builder.addAction(Notification.Action.Builder(null, "Try again", pending).build())
        }
        try { manager.notify(NOTE_ID, builder.build()) } catch (e: SecurityException) { /* notifications are not allowed */ }
    }

    private const val CHANNEL = "stopped"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
