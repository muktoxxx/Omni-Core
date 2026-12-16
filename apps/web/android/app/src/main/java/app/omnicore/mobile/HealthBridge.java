package app.omnicore.mobile;

import android.content.Context;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.ReadRecordsResponse;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.ActiveCaloriesBurnedRecord;
import android.health.connect.datatypes.DistanceRecord;
import android.health.connect.datatypes.ExerciseSessionRecord;
import android.health.connect.datatypes.HeartRateRecord;
import android.health.connect.datatypes.HydrationRecord;
import android.health.connect.datatypes.Record;
import android.health.connect.datatypes.SleepSessionRecord;
import android.health.connect.datatypes.StepsRecord;
import android.health.connect.datatypes.TotalCaloriesBurnedRecord;
import android.health.connect.datatypes.WeightRecord;
import android.os.Build;
import android.os.OutcomeReceiver;

import androidx.annotation.RequiresApi;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Health Connect reader (Android 14+ platform API, no extra dependency).
 * Reads the last 14 days of steps, calories, workouts, sleep, heart rate,
 * weight, hydration and distance — whatever the user granted and whatever
 * wrote into Health Connect (Samsung Health, Google Fit, or a Huawei band
 * via Huawei Health data sharing / the Health Sync bridge). Aggregates to
 * one JSON object per local day for POST /api/health/sync.
 */
@RequiresApi(api = Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
final class HealthBridge {

    static final String[] PERMISSIONS = {
        "android.permission.health.READ_STEPS",
        "android.permission.health.READ_ACTIVE_CALORIES_BURNED",
        "android.permission.health.READ_TOTAL_CALORIES_BURNED",
        "android.permission.health.READ_EXERCISE",
        "android.permission.health.READ_SLEEP",
        "android.permission.health.READ_HEART_RATE",
        "android.permission.health.READ_WEIGHT",
        "android.permission.health.READ_HYDRATION",
        "android.permission.health.READ_DISTANCE",
    };

    private HealthBridge() {}

    private static final class Day {
        long steps; double activeKcal, totalKcal, workoutMin, sleepH, hrSum, weight, waterL, distanceM;
        int hrN;
    }

    interface Done { void accept(JSONArray days, String error); }

    static void read(Context ctx, Done done) {
        new Thread(() -> {
            try {
                HealthConnectManager mgr = ctx.getSystemService(HealthConnectManager.class);
                if (mgr == null) { done.accept(null, "Health Connect is not available on this phone."); return; }
                ZoneId zone = ZoneId.systemDefault();
                Instant end = Instant.now();
                Instant start = LocalDate.now(zone).minusDays(13).atStartOfDay(zone).toInstant();
                Map<String, Day> days = new HashMap<>();
                java.util.function.Function<Instant, Day> day = t ->
                    days.computeIfAbsent(LocalDate.ofInstant(t, zone).toString(), k -> new Day());

                for (StepsRecord r : read(mgr, StepsRecord.class, start, end))
                    day.apply(r.getStartTime()).steps += r.getCount();
                for (ActiveCaloriesBurnedRecord r : read(mgr, ActiveCaloriesBurnedRecord.class, start, end))
                    day.apply(r.getStartTime()).activeKcal += r.getEnergy().getInCalories();
                for (TotalCaloriesBurnedRecord r : read(mgr, TotalCaloriesBurnedRecord.class, start, end))
                    day.apply(r.getStartTime()).totalKcal += r.getEnergy().getInCalories();
                for (ExerciseSessionRecord r : read(mgr, ExerciseSessionRecord.class, start, end))
                    day.apply(r.getStartTime()).workoutMin +=
                        Math.max(0, (r.getEndTime().toEpochMilli() - r.getStartTime().toEpochMilli()) / 60_000.0);
                for (SleepSessionRecord r : read(mgr, SleepSessionRecord.class, start, end))
                    // Sleep belongs to the morning it ends on.
                    day.apply(r.getEndTime()).sleepH +=
                        Math.max(0, (r.getEndTime().toEpochMilli() - r.getStartTime().toEpochMilli()) / 3_600_000.0);
                for (HeartRateRecord r : read(mgr, HeartRateRecord.class, start, end))
                    for (HeartRateRecord.HeartRateSample s : r.getSamples()) {
                        Day d = day.apply(s.getTime());
                        d.hrSum += s.getBeatsPerMinute(); d.hrN++;
                    }
                for (WeightRecord r : read(mgr, WeightRecord.class, start, end))
                    day.apply(r.getTime()).weight = r.getWeight().getInGrams() / 1000.0;
                for (HydrationRecord r : read(mgr, HydrationRecord.class, start, end))
                    day.apply(r.getStartTime()).waterL += r.getVolume().getInLiters();
                for (DistanceRecord r : read(mgr, DistanceRecord.class, start, end))
                    day.apply(r.getStartTime()).distanceM += r.getDistance().getInMeters();

                JSONArray out = new JSONArray();
                for (Map.Entry<String, Day> e : new java.util.TreeMap<>(days).entrySet()) {
                    Day d = e.getValue();
                    JSONObject o = new JSONObject();
                    o.put("day", e.getKey());
                    if (d.steps > 0) o.put("steps", d.steps);
                    if (d.activeKcal > 0) o.put("activeKcal", Math.round(d.activeKcal));
                    if (d.totalKcal > 0) o.put("totalKcal", Math.round(d.totalKcal));
                    if (d.workoutMin > 0) o.put("workoutMinutes", Math.round(d.workoutMin));
                    if (d.sleepH > 0) o.put("sleepHours", Math.round(d.sleepH * 100) / 100.0);
                    if (d.hrN > 0) o.put("avgHr", Math.round(d.hrSum / d.hrN));
                    if (d.weight > 0) o.put("weightKg", Math.round(d.weight * 10) / 10.0);
                    if (d.waterL > 0) o.put("waterLiters", Math.round(d.waterL * 100) / 100.0);
                    if (d.distanceM > 0) o.put("distanceM", Math.round(d.distanceM));
                    if (o.length() > 1) out.put(o);
                }
                done.accept(out, null);
            } catch (Exception e) {
                done.accept(null, "Couldn't read Health Connect: " + e.getMessage());
            }
        }).start();
    }

    /** One record type; a missing permission yields an empty list, not failure. */
    private static <T extends Record> List<T> read(
            HealthConnectManager mgr, Class<T> type, Instant start, Instant end) {
        ReadRecordsRequestUsingFilters<T> req = new ReadRecordsRequestUsingFilters.Builder<>(type)
            .setTimeRangeFilter(new TimeInstantRangeFilter.Builder()
                .setStartTime(start).setEndTime(end).build())
            .setPageSize(1000)
            .build();
        CountDownLatch latch = new CountDownLatch(1);
        @SuppressWarnings("unchecked")
        List<T>[] box = new List[1];
        mgr.readRecords(req, Executors.newSingleThreadExecutor(),
            new OutcomeReceiver<ReadRecordsResponse<T>, HealthConnectException>() {
                @Override public void onResult(ReadRecordsResponse<T> r) {
                    box[0] = r.getRecords(); latch.countDown();
                }
                @Override public void onError(HealthConnectException e) { latch.countDown(); }
            });
        try { latch.await(20, TimeUnit.SECONDS); } catch (InterruptedException ignored) {}
        return box[0] != null ? box[0] : java.util.Collections.emptyList();
    }
}
