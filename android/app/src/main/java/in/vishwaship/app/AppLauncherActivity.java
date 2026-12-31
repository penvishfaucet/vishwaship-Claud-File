package in.vishwaship.app;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.PropertyValuesHolder;
import android.animation.ValueAnimator;
import android.content.ComponentName;
import android.os.Bundle;
import android.view.View;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.view.animation.OvershootInterpolator;

import androidx.annotation.NonNull;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * The app's only screen of its own: the box logo animation, then the customer portal opens full screen in Chrome
 * (Trusted Web Activity).
 *
 * The animation runs INSIDE the launcher (shouldLaunchImmediately = false, then launchTwa() when it ends), never in an
 * activity in front of it: app 1.x started the launcher from a separate splash activity, and the library closed itself
 * again at once (the app closed right after the logo).
 *
 * While the logo plays, Chrome is woken up and starts loading the portal, so it shows soon after the animation.
 * Links opened from SMS / WhatsApp / email skip the animation and open straight away.
 */
public class AppLauncherActivity extends LauncherActivity {
    private boolean launched;
    private CustomTabsServiceConnection warmConnection;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (isFinishing() || !shouldAnimate()) return;
        setContentView(R.layout.opening);
        warmUpChrome();
        play();
    }

    /** Best effort: wake Chrome and let it fetch the portal while the animation plays. Never blocks the launch. */
    private void warmUpChrome() {
        try {
            String chrome = CustomTabsClient.getPackageName(this, null);
            if (chrome == null) return;
            warmConnection = new CustomTabsServiceConnection() {
                @Override
                public void onCustomTabsServiceConnected(@NonNull ComponentName name, @NonNull CustomTabsClient client) {
                    try {
                        client.warmup(0L);
                        CustomTabsSession session = client.newSession(null);
                        if (session != null) session.mayLaunchUrl(getLaunchingUrl(), null, null);
                    } catch (RuntimeException ignored) {
                    }
                }

                @Override
                public void onServiceDisconnected(ComponentName name) {
                }
            };
            if (!CustomTabsClient.bindCustomTabsService(this, chrome, warmConnection)) warmConnection = null;
        } catch (RuntimeException ignored) {
            warmConnection = null;
        }
    }

    @Override
    protected void onDestroy() {
        if (warmConnection != null) {
            try {
                unbindService(warmConnection);
            } catch (RuntimeException ignored) {
            }
            warmConnection = null;
        }
        super.onDestroy();
    }

    private boolean shouldAnimate() {
        return getIntent() == null || getIntent().getData() == null;
    }

    @Override
    protected boolean shouldLaunchImmediately() {
        return !shouldAnimate();
    }

    private void openPortal() {
        if (launched || isFinishing()) return;
        launched = true;
        launchTwa();
    }

    /** Only the box logo (owner 2027-01-01): it springs in, then breathes gently until the portal covers it. */
    private void play() {
        View logo = findViewById(R.id.logo);
        logo.setAlpha(0f);
        logo.setScaleX(0.4f);
        logo.setScaleY(0.4f);
        logo.setRotation(-24f);

        ObjectAnimator fade = ObjectAnimator.ofFloat(logo, View.ALPHA, 0f, 1f).setDuration(260);
        AnimatorSet spring = new AnimatorSet();
        spring.playTogether(
                ObjectAnimator.ofFloat(logo, View.SCALE_X, 0.4f, 1f),
                ObjectAnimator.ofFloat(logo, View.SCALE_Y, 0.4f, 1f),
                ObjectAnimator.ofFloat(logo, View.ROTATION, -24f, 0f));
        spring.setDuration(720);
        spring.setInterpolator(new OvershootInterpolator(1.8f));

        AnimatorSet all = new AnimatorSet();
        all.playTogether(fade, spring);
        all.setStartDelay(120);
        all.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                breathe(logo);
                getWindow().getDecorView().postDelayed(AppLauncherActivity.this::openPortal, 500);
            }
        });
        all.start();
        // Safety net: the portal always opens, even if animations are switched off on the phone.
        getWindow().getDecorView().postDelayed(this::openPortal, 4000);
    }

    /** Keeps the logo alive while Chrome comes up. A fixed number of beats, so nothing runs on behind the portal. */
    private void breathe(View logo) {
        ObjectAnimator beat = ObjectAnimator.ofPropertyValuesHolder(logo,
                PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 1.06f),
                PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 1.06f)).setDuration(600);
        beat.setInterpolator(new AccelerateDecelerateInterpolator());
        beat.setRepeatMode(ValueAnimator.REVERSE);
        beat.setRepeatCount(9);
        beat.start();
    }
}
