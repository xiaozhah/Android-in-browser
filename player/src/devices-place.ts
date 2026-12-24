// Where the browser says the device is: latitude, longitude, accuracy (m), altitude (m), course (degrees), speed (m/s).
import type { Source } from "./devices-app.ts";

export function webPlace(log: (l: string) => void): Source | undefined {
	if (!navigator.geolocation) return undefined;
	let id: number | undefined;
	return {
		// The browser asks the user here.
		start(hear) {
			id = navigator.geolocation.watchPosition(({ coords: c }) => hear([c.latitude, c.longitude, c.accuracy, c.altitude, c.heading, c.speed]),
				(e) => log(`location: ${e.message}`), { enableHighAccuracy: true, maximumAge: 5000 });
		},
		stop() {
			if (id !== undefined) navigator.geolocation.clearWatch(id);
			id = undefined;
		},
	};
}
