// An app's side of the devices, for tests: reads one as any app does and prints what it got. Runs as the shell user.
//   CLASSPATH=listen.dex app_process /system/bin Listen sensors|place|mic|clip SECONDS
import android.content.Context;
import android.content.ContextWrapper;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.IBinder;
import android.os.Looper;
import android.system.Os;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.util.Arrays;
import java.util.TreeMap;

public class Listen {
	static final TreeMap<Integer, float[]> last = new TreeMap<>();
	static final TreeMap<Integer, Integer> count = new TreeMap<>();

	@SuppressWarnings({ "deprecation", "unchecked" })
	public static void main(String[] args) throws Exception {
		Os.setgid(2000);
		Os.setuid(2000);
		Looper.prepareMainLooper();
		Class<?> at = Class.forName("android.app.ActivityThread");
		Constructor<?> c = at.getDeclaredConstructor();
		c.setAccessible(true);
		Object thread = c.newInstance();
		Field current = at.getDeclaredField("sCurrentActivityThread");
		current.setAccessible(true);
		current.set(null, thread);
		String name = "com.android.shell";
		Context context = new ContextWrapper((Context) at.getDeclaredMethod("getSystemContext").invoke(thread)) {
			@Override public String getPackageName() { return name; }
			@Override public String getOpPackageName() { return name; }
			@Override public Context getApplicationContext() { return this; }
			@Override public android.content.AttributionSource getAttributionSource() {
				return new android.content.AttributionSource.Builder(2000).setPackageName(name).build();
			}
		};
		long seconds = Long.parseLong(args[1]);
		new Thread(() -> {
			try { Thread.sleep(seconds * 1000); } catch (InterruptedException e) { }
			last.forEach((t, v) -> System.out.println("type " + t + ": " + count.get(t) + " events, last " + Arrays.toString(v)));
			System.exit(0);
		}).start();
		switch (args[0]) {
			case "sensors": {
				Constructor<?> m = Class.forName("android.hardware.SystemSensorManager").getDeclaredConstructor(Context.class, Looper.class);
				m.setAccessible(true);
				SensorManager s = (SensorManager) m.newInstance(context, Looper.getMainLooper());
				SensorEventListener l = new SensorEventListener() {
					@Override public void onSensorChanged(SensorEvent e) {
						last.put(e.sensor.getType(), e.values.clone());
						count.merge(e.sensor.getType(), 1, Integer::sum);
					}
					@Override public void onAccuracyChanged(Sensor x, int a) { }
				};
				for (int t : new int[] { Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_MAGNETIC_FIELD, Sensor.TYPE_ROTATION_VECTOR, Sensor.TYPE_ORIENTATION })
					System.out.println("register " + t + " " + s.registerListener(l, s.getDefaultSensor(t), 20000));
				break;
			}
			case "place": {
				IBinder b = (IBinder) Class.forName("android.os.ServiceManager").getMethod("getService", String.class).invoke(null, "location");
				Object service = Class.forName("android.location.ILocationManager$Stub").getMethod("asInterface", IBinder.class).invoke(null, b);
				for (Constructor<?> k : LocationManager.class.getDeclaredConstructors()) if (k.getParameterCount() == 2) {
					k.setAccessible(true);
					((LocationManager) k.newInstance(context, service)).requestLocationUpdates(args.length > 2 ? args[2] : "gps", 1000, 0, (Location l) -> System.out.println(l), Looper.getMainLooper());
				}
				break;
			}
			case "mic": {
				int rate = 48000;
				AudioRecord r = new AudioRecord.Builder().setContext(context).setAudioSource(MediaRecorder.AudioSource.MIC)
					.setAudioFormat(new AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build())
					.setBufferSizeInBytes(rate).build();
				r.startRecording();
				short[] b = new short[rate / 2];
				for (long i = 0; i < seconds * 2 - 1; i++) {
					int n = r.read(b, 0, b.length), peak = 0, cross = 0;
					for (int j = 0; j < n; j++) {
						peak = Math.max(peak, Math.abs(b[j]));
						if (j > 0 && b[j - 1] < 0 && b[j] >= 0) cross++;
					}
					// The tone of a pure sound, from how often it crosses zero.
					System.out.println(n + " samples, peak " + peak + ", " + cross * 2 + " Hz");
				}
				r.stop();
				r.release();
				break;
			}
			default: System.out.println("?");
		}
		Looper.loop();
	}
}
