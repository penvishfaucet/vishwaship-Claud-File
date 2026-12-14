package in.vishwaship.crm;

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
 * Shows the website's CRM push notifications as Vishwaship CRM notifications. The server tags every CRM push
 * "crm:<category>:<id>"; Chrome passes that tag inside platformTag. Each category gets its own Android channel with its
 * own sound (res/raw/crm_<category>.wav), so a salesperson can tell a new lead from an escalation without looking, and
 * can mute or change any category in Android settings. Anything else falls back to the library's default handling.
 */
public class CrmDelegationService extends DelegationService {
    private static final String[][] CATEGORIES = {
        {"new_lead", "New lead"}, {"assigned", "Lead assigned"}, {"whatsapp", "Incoming WhatsApp"},
        {"followup", "Follow-up reminder"}, {"overdue", "Overdue follow-up"}, {"meeting", "Meeting reminder"},
        {"recharge", "Customer recharge"}, {"conversion", "Customer conversion"}, {"instruction", "Admin instruction"},
        {"escalation", "Critical escalation"},
    };

    private static String categoryOf(String platformTag) {
        if (platformTag == null) return null;
        int i = platformTag.indexOf("crm:");
        if (i < 0) return null;
        String rest = platformTag.substring(i + 4);
        int end = rest.indexOf(':');
        String key = end < 0 ? rest : rest.substring(0, end);
        for (String[] c : CATEGORIES) if (c[0].equals(key)) return key;
        return null;
    }

    private static String labelOf(String key) {
        for (String[] c : CATEGORIES) if (c[0].equals(key)) return c[1];
        return key;
    }

    private String ensureChannel(NotificationManager nm, String key) {
        String id = "crm_" + key;
        if (nm.getNotificationChannel(id) != null) return id;
        boolean urgent = key.equals("escalation") || key.equals("overdue") || key.equals("instruction");
        NotificationChannel ch = new NotificationChannel(id, labelOf(key), NotificationManager.IMPORTANCE_HIGH);
        int res = getResources().getIdentifier("crm_" + key, "raw", getPackageName());
        if (res != 0) {
            Uri sound = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + getPackageName() + "/" + res);
            ch.setSound(sound, new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build());
        }
        ch.enableVibration(true);
        ch.setVibrationPattern(urgent ? new long[]{0, 400, 150, 400, 150, 600} : new long[]{0, 200, 100, 200});
        nm.createNotificationChannel(ch);
        return id;
    }

    @Override
    public boolean onNotifyNotificationWithChannel(String platformTag, int platformId, Notification notification, String channelName) {
        String key = categoryOf(platformTag);
        if (key == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
        }
        try {
            if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return false;
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm == null) return false;
            String id = ensureChannel(nm, key);
            NotificationChannel ch = nm.getNotificationChannel(id);
            if (ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE) return false;
            Notification n = Notification.Builder.recoverBuilder(this, notification).setChannelId(id).build();
            nm.notify(platformTag, platformId, n);
            return true;
        } catch (RuntimeException e) {
            return super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
        }
    }
}
