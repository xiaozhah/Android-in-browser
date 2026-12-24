// What a page knows of the device it runs on, given to Android: src/devices-guest.ts starts this program as root with
// app_process and talks to it in lines on stdin and stdout.
//   CLASSPATH=devices.dex app_process /system/bin --nice-name=page-devices Devices
// In:
//   motion ax ay az gx gy gz mx my mz    accelerometer (m/s2), gyroscope (rad/s), magnetometer (uT); - for one that is not known
//   location lat lon accuracy altitude bearing speed   - for one that is not known
//   clip BASE64                          the clipboard's text
//   clip?                                asks for the clipboard's text
// Out:
//   ready | error TEXT
//   clip BASE64                          the answer to clip?
// It runs only while an app uses one of these (the page watches for that): a Java program costs 40 MB.
// Android's hidden interfaces are reached by reflection, so that the public SDK is enough to compile this.
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.ContextWrapper;
import android.hardware.Sensor;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationManager;
import android.location.provider.ProviderProperties;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import java.io.BufferedReader;
import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

public class Devices {
	static final PrintStream OUT = new PrintStream(new FileOutputStream(FileDescriptor.out), true, StandardCharsets.UTF_8);
	static final int[] TYPES = { Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_MAGNETIC_FIELD };
	/** The sensor service's DATA_INJECTION: apps get what is injected, and the image's made-up sensors rest. */
	static final int INJECTION = 1;
	static final String[] PROVIDERS = { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER };
	static Context context;
	static SensorManager sensors;
	static final Sensor[] mine = new Sensor[TYPES.length];
	static Method inject;
	static LocationManager where;
	static ClipboardManager clips;

	@SuppressWarnings("deprecation") // app_process makes no main looper, and only this one makes it
	public static void main(String[] args) throws Exception {
		Looper.prepareMainLooper();
		Class<?> at = Class.forName("android.app.ActivityThread");
		Constructor<?> c = at.getDeclaredConstructor();
		c.setAccessible(true);
		Object thread = c.newInstance();
		Field current = at.getDeclaredField("sCurrentActivityThread");
		current.setAccessible(true);
		current.set(null, thread);
		Context system = (Context) at.getDeclaredMethod("getSystemContext").invoke(thread);
		String name = "root";
		// The services check that a caller's package is its user's.
		context = new ContextWrapper(system) {
			@Override public String getPackageName() { return name; }
			@Override public String getOpPackageName() { return name; }
			@Override public Context getApplicationContext() { return this; }
			@Override public android.content.AttributionSource getAttributionSource() {
				return new android.content.AttributionSource.Builder(android.os.Process.myUid()).setPackageName(name).build();
			}
		};
		part("sensors", Devices::sensors);
		part("location", Devices::location);
		part("clipboard", Devices::clipboard);
		say("ready");
		new Thread(Devices::serve, "in").start();
		Looper.loop();
	}

	interface Part { void run() throws Exception; }
	static void part(String what, Part p) {
		try {
			p.run();
		} catch (Throwable e) {
			Throwable t = e.getCause() != null ? e.getCause() : e;
			say("error " + what + ": " + String.valueOf(t).replace('\n', ' '));
		}
	}
	static synchronized void say(String line) { OUT.println(line); }

	static void serve() {
		try (BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
			for (String l; (l = in.readLine()) != null; ) {
				String[] a = l.split(" ");
				part(a[0], () -> {
					switch (a[0]) {
						case "motion": motion(a); break;
						case "location": move(a); break;
						case "clip": copy(new String(Base64.getDecoder().decode(a.length > 1 ? a[1] : ""), StandardCharsets.UTF_8)); break;
						case "clip?": copied(); break;
						default: say("error request");
					}
				});
			}
		} catch (Throwable e) {
			// The page is gone.
		}
		System.exit(0);
	}

	// Sensors

	static void sensors() throws Exception {
		Constructor<?> c = Class.forName("android.hardware.SystemSensorManager").getDeclaredConstructor(Context.class, Looper.class);
		c.setAccessible(true);
		sensors = (SensorManager) c.newInstance(context, Looper.getMainLooper());
		for (int i = 0; i < TYPES.length; i++)
			for (Sensor s : sensors.getSensorList(TYPES[i])) if (mine[i] == null && !s.getVendor().equals("AOSP")) mine[i] = s;
		Method m = SensorManager.class.getDeclaredMethod("initDataInjection", boolean.class, int.class);
		m.setAccessible(true);
		if (!(Boolean) m.invoke(sensors, true, INJECTION)) throw new IllegalStateException("data injection is off");
		inject = SensorManager.class.getDeclaredMethod("injectSensorData", Sensor.class, float[].class, int.class, long.class);
		inject.setAccessible(true);
	}

	static void motion(String[] a) throws Exception {
		long now = SystemClock.elapsedRealtimeNanos();
		for (int i = 0; i < TYPES.length; i++) {
			if (mine[i] == null || a[1 + 3 * i].equals("-")) continue;
			float[] v = { Float.parseFloat(a[1 + 3 * i]), Float.parseFloat(a[2 + 3 * i]), Float.parseFloat(a[3 + 3 * i]) };
			inject.invoke(sensors, mine[i], v, SensorManager.SENSOR_STATUS_ACCURACY_HIGH, now);
		}
	}

	// Location

	static void location() throws Exception {
		where = (LocationManager) context.getSystemService(Context.LOCATION_SERVICE);
		Constructor<LocationManager> make = null;
		for (Constructor<?> c : LocationManager.class.getDeclaredConstructors()) if (c.getParameterCount() == 2) make = (Constructor<LocationManager>) c;
		IBinder b = (IBinder) Class.forName("android.os.ServiceManager").getMethod("getService", String.class).invoke(null, "location");
		Object service = Class.forName("android.location.ILocationManager$Stub").getMethod("asInterface", IBinder.class).invoke(null, b);
		make.setAccessible(true);
		where = make.newInstance(context, service);
		for (String p : PROVIDERS) {
			where.addTestProvider(p, new ProviderProperties.Builder().setHasAltitudeSupport(true).setHasSpeedSupport(true)
				.setHasBearingSupport(true).setPowerUsage(ProviderProperties.POWER_USAGE_HIGH).setAccuracy(ProviderProperties.ACCURACY_FINE).build());
			where.setTestProviderEnabled(p, true);
		}
	}

	static void move(String[] a) {
		Location l = new Location(PROVIDERS[0]);
		l.setLatitude(Double.parseDouble(a[1]));
		l.setLongitude(Double.parseDouble(a[2]));
		l.setAccuracy(a[3].equals("-") ? 100 : Float.parseFloat(a[3]));
		if (!a[4].equals("-")) l.setAltitude(Double.parseDouble(a[4]));
		if (!a[5].equals("-")) l.setBearing(Float.parseFloat(a[5]));
		if (!a[6].equals("-")) l.setSpeed(Float.parseFloat(a[6]));
		l.setTime(System.currentTimeMillis());
		l.setElapsedRealtimeNanos(SystemClock.elapsedRealtimeNanos());
		for (String p : PROVIDERS) {
			l.setProvider(p);
			where.setTestProviderLocation(p, l);
		}
	}

	// Clipboard

	static void clipboard() throws Exception {
		Constructor<?> c = ClipboardManager.class.getDeclaredConstructor(Context.class, Handler.class);
		c.setAccessible(true);
		clips = (ClipboardManager) c.newInstance(context, new Handler(Looper.getMainLooper()));
	}

	static void copied() {
		ClipData d = clips.getPrimaryClip();
		CharSequence t = d == null || d.getItemCount() == 0 ? "" : d.getItemAt(0).coerceToText(context);
		say("clip " + Base64.getEncoder().encodeToString(t.toString().getBytes(StandardCharsets.UTF_8)));
	}

	static void copy(String text) {
		clips.setPrimaryClip(ClipData.newPlainText("", text));
	}
}
