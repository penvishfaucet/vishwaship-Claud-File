package in.vishwaship.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationManagerCompat;

import com.google.androidbrowserhelper.trusted.DelegationService;

/**
 * Shows the website's push notifications as Vishwaship app notifications. The owner's "talk to this customer now" alert
 * (server tag "owner:alert:<id>", inside Chrome's platformTag) gets its own channel with a 12 second ring
 * (res/raw/owner_alert), so it is never mistaken for another message. Everything else: the library's default handling.
 * A channel's sound can never be changed once it exists on a phone: a new sound needs a new channel id.
 */
public class AppDelegationService extends DelegationService {
    private static final String TAG = "owner:alert:";
    private static final String CHANNEL = "owner_alert_1";

    private void ensureChannel(NotificationManager nm) {
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "ज़रूरी ग्राहक (तुरंत बात करें)", NotificationManager.IMPORTANCE_HIGH);
        Uri sound = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + getPackageName() + "/" + R.raw.owner_alert);
        ch.setSound(sound, new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build());
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 700, 300, 700, 300, 700, 1300, 700, 300, 700, 300, 700, 1300, 700, 300, 700, 300, 700});
        nm.createNotificationChannel(ch);
    }

    @Override
    public boolean onNotifyNotificationWithChannel(String platformTag, int platformId, Notification notification, String channelName) {
        if (platformTag == null || !platformTag.contains(TAG) || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
        }
        try {
            if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return false;
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm == null) return false;
            ensureChannel(nm);
            NotificationChannel ch = nm.getNotificationChannel(CHANNEL);
            if (ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
            nm.notify(platformTag, platformId, Notification.Builder.recoverBuilder(this, notification).setChannelId(CHANNEL).build());
            return true;
        } catch (RuntimeException e) {
            return super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
        }
    }
}
