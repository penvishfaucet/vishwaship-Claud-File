package in.vishwaship.app;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.AnimatorSet;
import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.content.ComponentName;
import android.graphics.drawable.Drawable;
import android.os.Bundle;
import android.view.View;
import android.view.animation.DecelerateInterpolator;
import android.view.animation.OvershootInterpolator;
import android.widget.ImageView;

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
        View icon = findViewById(R.id.icon);
        ImageView logo = findViewById(R.id.logo);
        View line = findViewById(R.id.line);
        View tagline = findViewById(R.id.tagline);
        View tagline2 = findViewById(R.id.tagline2);
        View secure = findViewById(R.id.secure);
        Drawable clip = logo.getDrawable();

        icon.setAlpha(0f);
        icon.setScaleX(0.2f);
        icon.setScaleY(0.2f);
        icon.setRotation(-28f);
        clip.setLevel(0);
        line.setPivotX(0f);
        line.setScaleX(0f);
        tagline.setAlpha(0f);
        tagline.setTranslationY(24f);
        tagline2.setAlpha(0f);
        tagline2.setTranslationY(36f);
        secure.setAlpha(0f);

        // 1. The box icon pops in with a little bounce and turn.
        AnimatorSet pop = new AnimatorSet();
        pop.playTogether(
                ObjectAnimator.ofFloat(icon, View.ALPHA, 0f, 1f).setDuration(220),
                ObjectAnimator.ofFloat(icon, View.SCALE_X, 0.2f, 1f).setDuration(520),
                ObjectAnimator.ofFloat(icon, View.SCALE_Y, 0.2f, 1f).setDuration(520),
                ObjectAnimator.ofFloat(icon, View.ROTATION, -28f, 0f).setDuration(560));
        pop.setInterpolator(new OvershootInterpolator(2.2f));

        // 2. The full logo sweeps open from the icon; the orange line and the tagline follow.
        ValueAnimator reveal = ValueAnimator.ofFloat(0f, 1f).setDuration(520);
        reveal.setInterpolator(new DecelerateInterpolator(1.6f));
        reveal.addUpdateListener(a -> {
            float r = (float) a.getAnimatedValue();
            clip.setLevel((int) (10000 * (0.23f + 0.77f * r)));
            icon.setAlpha(1f - r);
        });
        ObjectAnimator grow = ObjectAnimator.ofFloat(line, View.SCALE_X, 0f, 1f).setDuration(520);
        grow.setStartDelay(180);
        grow.setInterpolator(new DecelerateInterpolator(1.6f));
        // "BIG & SMALL" rises in, then "We Ship It All." follows.
        AnimatorSet tag = new AnimatorSet();
        tag.playTogether(
                ObjectAnimator.ofFloat(tagline, View.ALPHA, 0f, 1f).setDuration(380),
                ObjectAnimator.ofFloat(tagline, View.TRANSLATION_Y, 24f, 0f).setDuration(420));
        tag.setInterpolator(new DecelerateInterpolator(1.8f));
        tag.setStartDelay(360);
        AnimatorSet tag2 = new AnimatorSet();
        tag2.playTogether(
                ObjectAnimator.ofFloat(tagline2, View.ALPHA, 0f, 1f).setDuration(420),
                ObjectAnimator.ofFloat(tagline2, View.TRANSLATION_Y, 36f, 0f).setDuration(520));
        tag2.setInterpolator(new OvershootInterpolator(1.4f));
        tag2.setStartDelay(560);
        ObjectAnimator sec = ObjectAnimator.ofFloat(secure, View.ALPHA, 0f, 1f).setDuration(360);
        sec.setStartDelay(700);
        AnimatorSet open = new AnimatorSet();
        open.playTogether(reveal, grow, tag, tag2, sec);

        AnimatorSet all = new AnimatorSet();
        all.playSequentially(pop, open);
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
