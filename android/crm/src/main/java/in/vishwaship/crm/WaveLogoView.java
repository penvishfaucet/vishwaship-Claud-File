package in.vishwaship.crm;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.util.AttributeSet;
import android.view.View;

/**
 * The full Vishwaship logo, drawn in thin vertical strips that ride a wave (owner 2026-12-15: "the whole logo should run
 * like a wave"). As progress goes 0 → 1 a wave front sweeps left to right: each strip rises in as the front reaches it,
 * the whole logo ripples, and the ripple calms down until the logo rests perfectly still at 1.
 */
public class WaveLogoView extends View {
    private static final int STRIPS = 60;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Rect src = new Rect();
    private final RectF dst = new RectF();
    private Bitmap logo;
    private float progress;

    public WaveLogoView(Context context, AttributeSet attrs) {
        super(context, attrs);
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inScaled = false;
        logo = BitmapFactory.decodeResource(getResources(), R.drawable.vs_logo, o);
        setContentDescription("Vishwaship");
    }

    /** 0 = nothing shown, 1 = the logo at rest. */
    public void setProgress(float p) {
        progress = Math.max(0f, Math.min(1f, p));
        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (logo == null) return;
        float vw = getWidth(), vh = getHeight();
        float scale = Math.min(vw / logo.getWidth(), vh / logo.getHeight());
        float w = logo.getWidth() * scale, h = logo.getHeight() * scale;
        float left = (vw - w) / 2f, top = (vh - h) / 2f;

        float t = progress;
        float front = -0.25f + 1.6f * t;                      // the wave front, moving left → right
        float calm = (float) Math.pow(1f - t, 1.4);           // ripple fades out completely at the end
        float amp = h * 0.16f * calm;
        int bw = logo.getWidth();
        for (int i = 0; i < STRIPS; i++) {
            float u = (i + 0.5f) / STRIPS;                    // strip position 0..1
            float shown = (front - u) / 0.18f;                // 0 before the front reaches it, 1 a little after
            if (shown <= 0f) continue;
            shown = Math.min(1f, shown);
            double phase = 2 * Math.PI * (u * 1.3 - t * 2.6);
            float dy = (float) (Math.sin(phase) * amp) + (1f - shown) * h * 0.35f;
            int sx0 = bw * i / STRIPS, sx1 = bw * (i + 1) / STRIPS;
            src.set(sx0, 0, sx1, logo.getHeight());
            dst.set(left + sx0 * scale, top + dy, left + sx1 * scale + 1f, top + dy + h);  // +1px: no seams
            paint.setAlpha((int) (255 * shown));
            canvas.drawBitmap(logo, src, dst, paint);
        }
    }
}
