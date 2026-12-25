package in.vishwaship.crm;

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
 * Opening screen of the CRM app (owner 2026-12-15): the Vishwaship logo waves in, then "CRM" and, small below it,
 * "Customer Relationship Management"; then https://www.vishwaship.in/crm/ (Sales360) opens full screen in Chrome (TWA).
 *
 * Like the customer app, the animation runs INSIDE the launcher (shouldLaunchImmediately = false, then launchTwa()),
 * never in an activity in front of it. Links from notifications skip it and open straight away.
 */
public class CrmLauncherActivity extends LauncherActivity {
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

    /** Best effort: wake Chrome and let it fetch the CRM while the animation plays. Never blocks the launch. */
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

    private void openCrm() {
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

        // 2. The orange line, "CRM" and "Customer Relationship Management" follow while the wave calms down.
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
                getWindow().getDecorView().postDelayed(CrmLauncherActivity.this::openCrm, 650);
            }
        });
        all.start();
        // Safety net: the CRM always opens, even if animations are switched off on the phone.
        getWindow().getDecorView().postDelayed(this::openCrm, 4000);
    }
}
