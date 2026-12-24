import CoreLocation
import CoreMotion
import WebKit

/// The iPhone's sensors, place, battery and clipboard for the page (player/src/devices-app.ts), each only while Android
/// uses it: {t, on} starts or stops one, and deviceEvent(t, values) in the page gets what it gives.
final class PhoneDevices: NSObject, WKScriptMessageHandler, CLLocationManagerDelegate {
    weak var page: WKWebView?
    /// The one site that is listened to.
    private let host: String
    private let motion = CMMotionManager()
    private let place = CLLocationManager()
    private var wantsPlace = false
    private var battery: [NSObjectProtocol] = []

    init(host: String) {
        self.host = host
        super.init()
        place.delegate = self
        place.desiredAccuracy = kCLLocationAccuracyBest
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == host,
              let m = message.body as? [String: Any], let t = m["t"] as? String else { return }
        let on = m["on"] as? Bool ?? false
        switch t {
        case "motion": on ? startMotion() : motion.stopDeviceMotionUpdates()
        case "location":
            wantsPlace = on
            on ? startPlace() : place.stopUpdatingLocation()
        case "battery": on ? startBattery() : stopBattery()
        case "haptic": UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: m["strength"] as? Double ?? 1)
        case "copy": if let s = m["text"] as? String { UIPasteboard.general.string = s }
        default: break
        }
    }

    /// The page is gone or starts anew.
    func stop() {
        motion.stopDeviceMotionUpdates()
        wantsPlace = false
        place.stopUpdatingLocation()
        stopBattery()
    }

    private func tell(_ t: String, _ v: [Double?]) {
        let list = v.map { $0.flatMap { $0.isFinite ? String($0) : nil } ?? "null" }.joined(separator: ",")
        page?.evaluateJavaScript("globalThis.deviceEvent?.('\(t)',[\(list)])")
    }

    // Android's axes are the iPhone's; its accelerometer has the other sign, and m/s2 instead of g.
    private func startMotion() {
        guard motion.isDeviceMotionAvailable else { return }
        motion.deviceMotionUpdateInterval = 1.0 / 50
        let frame: CMAttitudeReferenceFrame = CMMotionManager.availableAttitudeReferenceFrames().contains(.xArbitraryCorrectedZVertical)
            ? .xArbitraryCorrectedZVertical : .xArbitraryZVertical
        motion.startDeviceMotionUpdates(using: frame, to: .main) { [weak self] d, _ in
            guard let d else { return }
            let g = -9.80665, a = d.userAcceleration, u = d.gravity, r = d.rotationRate, f = d.magneticField
            let known = f.accuracy != .uncalibrated
            self?.tell("motion", [(a.x + u.x) * g, (a.y + u.y) * g, (a.z + u.z) * g, r.x, r.y, r.z,
                                  known ? f.field.x : nil, known ? f.field.y : nil, known ? f.field.z : nil])
        }
    }

    private func startPlace() {
        switch place.authorizationStatus {
        case .notDetermined: place.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways: place.startUpdatingLocation()
        default: break
        }
    }
    func locationManagerDidChangeAuthorization(_ m: CLLocationManager) { if wantsPlace, m.authorizationStatus != .notDetermined { startPlace() } }
    func locationManager(_ m: CLLocationManager, didFailWithError error: Error) {}
    func locationManager(_ m: CLLocationManager, didUpdateLocations all: [CLLocation]) {
        guard wantsPlace, let l = all.last else { return }
        tell("location", [l.coordinate.latitude, l.coordinate.longitude, l.horizontalAccuracy, l.verticalAccuracy > 0 ? l.ellipsoidalAltitude : nil,
                          l.course >= 0 ? l.course : nil, l.speed >= 0 ? l.speed : nil])
    }

    private func startBattery() {
        let d = UIDevice.current
        d.isBatteryMonitoringEnabled = true
        let now = { [weak self] in self?.tell("battery", [Double(d.batteryLevel), Double(d.batteryState.rawValue)]) }
        battery = [UIDevice.batteryLevelDidChangeNotification, UIDevice.batteryStateDidChangeNotification].map {
            NotificationCenter.default.addObserver(forName: $0, object: nil, queue: .main) { _ in now() }
        }
        now()
    }
    private func stopBattery() {
        battery.forEach(NotificationCenter.default.removeObserver)
        battery = []
    }
}
