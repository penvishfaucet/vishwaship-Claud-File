package in.vishwaship.app;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.content.ComponentName;
import android.os.Bundle;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;

import androidx.annotation.NonNull;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/**
 * The app's only screen of its own: the Vishwaship logo animation, then the customer portal opens full screen in Chrome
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

    private void play() {
        WaveLogoView logo = findViewById(R.id.logo);
        View line = findViewById(R.id.line);
        View tagline = findViewById(R.id.tagline);
        View tagline2 = findViewById(R.id.tagline2);
        View secure = findViewById(R.id.secure);

        logo.setProgress(0f);
        line.setPivotX(0f);
        line.setScaleX(0f);
        tagline.setAlpha(0f);
        tagline.setTranslationY(24f);
        tagline2.setAlpha(0f);
        tagline2.setTranslationY(36f);
        secure.setAlpha(0f);

        // 1. The whole logo runs in like a wave, ripples, then settles.
        ValueAnimator wave = ValueAnimator.ofFloat(0f, 1f).setDuration(1700);
        wave.setInterpolator(new DecelerateInterpolator(1.1f));
        wave.addUpdateListener(a -> logo.setProgress((float) a.getAnimatedValue()));

        // 2. The orange line, "BIG & SMALL" and "We Ship It All." follow while the wave calms down.
        ObjectAnimator grow = ObjectAnimator.ofFloat(line, View.SCALE_X, 0f, 1f).setDuration(520);
        grow.setStartDelay(900);
        grow.setInterpolator(new DecelerateInterpolator(1.6f));
        AnimatorSet tag = new AnimatorSet();
        tag.playTogether(
                ObjectAnimator.ofFloat(tagline, View.ALPHA, 0f, 1f).setDuration(380),
                ObjectAnimator.ofFloat(tagline, View.TRANSLATION_Y, 24f, 0f).setDuration(420));
        tag.setInterpolator(new DecelerateInterpolator(1.8f));
        tag.setStartDelay(1100);
        AnimatorSet tag2 = new AnimatorSet();
        tag2.playTogether(
                ObjectAnimator.ofFloat(tagline2, View.ALPHA, 0f, 1f).setDuration(420),
                ObjectAnimator.ofFloat(tagline2, View.TRANSLATION_Y, 36f, 0f).setDuration(520));
        tag2.setInterpolator(new OvershootInterpolator(1.4f));
        tag2.setStartDelay(1300);
        ObjectAnimator sec = ObjectAnimator.ofFloat(secure, View.ALPHA, 0f, 1f).setDuration(360);
        sec.setStartDelay(1400);

        AnimatorSet all = new AnimatorSet();
        all.playTogether(wave, grow, tag, tag2, sec);
        all.setStartDelay(120);
        all.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                getWindow().getDecorView().postDelayed(AppLauncherActivity.this::openPortal, 650);
            }
        });
        all.start();
        // Safety net: the portal always opens, even if animations are switched off on the phone.
        getWindow().getDecorView().postDelayed(this::openPortal, 4000);
    }
}
