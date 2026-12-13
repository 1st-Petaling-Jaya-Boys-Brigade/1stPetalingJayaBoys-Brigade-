package org.firstpjbb.portal;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;

import android.Manifest;
import android.app.Instrumentation;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class NotificationIconTest {
    @Test
    public void firebaseDefaultAndNativePushUseTheStatusBadge() throws Exception {
        Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
        Context context = instrumentation.getTargetContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            instrumentation.getUiAutomation().grantRuntimePermission(
                context.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
        }

        int firebaseDefault = context.getPackageManager()
            .getApplicationInfo(context.getPackageName(), PackageManager.GET_META_DATA)
            .metaData.getInt("com.google.firebase.messaging.default_notification_icon");
        assertEquals(R.drawable.ic_stat_portal, firebaseDefault);

        NotificationManager manager = context.getSystemService(NotificationManager.class);
        String tag = "portal_icon_test_" + SystemClock.uptimeMillis();
        int id = 7215;
        try {
            PortalFirebaseMessagingService.showPushNotification(
                context, tag, id, "Portal icon test", "Local test notification", "home", "", "");
            Notification posted = null;
            for (int attempt = 0; attempt < 20 && posted == null; attempt++) {
                for (StatusBarNotification current : manager.getActiveNotifications()) {
                    if (tag.equals(current.getTag()) && current.getId() == id) {
                        posted = current.getNotification();
                        break;
                    }
                }
                if (posted == null) SystemClock.sleep(50);
            }
            assertNotNull("The native notification must be posted", posted);
            assertEquals(firebaseDefault, posted.getSmallIcon().getResId());
            assertNotNull("The native notification should include the colour crest", posted.getLargeIcon());
        } finally {
            manager.cancel(tag, id);
        }
    }
}
