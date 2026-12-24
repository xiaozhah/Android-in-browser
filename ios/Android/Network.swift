import Network
import WebKit

/// Android's internet: a Wisp server inside the app. The page hands over packets and this opens the connections, on
/// whatever network the iPhone is on. Packets: [type u8][stream u32 LE][payload]; 1 CONNECT (1 TCP or 2 UDP, port
/// u16 LE, host), 2 DATA, 3 CONTINUE (packets the page may send, u32 LE), 4 CLOSE (reason), and of our own
/// 5 PAUSE and 6 RESUME, for a page that reads more slowly than the host sends.
final class PhoneNetwork: NSObject, WKScriptMessageHandler {
    private final class Stream {
        let connection: NWConnection
        let udp: Bool
        var used = 0, paused = false, waiting = false
        init(_ connection: NWConnection, udp: Bool) { (self.connection, self.udp) = (connection, udp) }
    }
    private static let credit = 128, high = 1 << 20

    weak var page: WKWebView?
    /// The one site whose packets are taken.
    let host: String
    private let queue = DispatchQueue(label: "network")
    // Only on `queue`:
    private var streams: [UInt32: Stream] = [:]
    private var out: [Data] = [], outBytes = 0, sending = false, session = 0

    init(host: String) { self.host = host }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == host else { return }
        if let list = message.body as? [String] {
            queue.async { for s in list { if let d = Data(base64Encoded: s) { self.packet([UInt8](d)) } } }
        } else if let t = (message.body as? [String: String])?["t"] {
            queue.async {
                self.reset()
                if t == "open" { self.send(3, 0, Self.credit32) }
            }
        }
    }

    /// Ends every connection: the page is gone or starts anew.
    func stop() { queue.async { self.reset() } }

    private func reset() {
        for s in streams.values { s.connection.cancel() }
        streams = [:]
        (out, outBytes, sending) = ([], 0, false)
        session += 1
    }

    private static let credit32 = withUnsafeBytes(of: UInt32(credit).littleEndian) { Data($0) }

    private func packet(_ m: [UInt8]) {
        guard m.count >= 5 else { return }
        let id = UInt32(m[1]) | UInt32(m[2]) << 8 | UInt32(m[3]) << 16 | UInt32(m[4]) << 24
        if m[0] == 1 { return connect(id, m) }
        guard let s = streams[id] else { return }
        switch m[0] {
        case 2:
            s.connection.send(content: Data(m[5...]), completion: .contentProcessed { [weak self, weak s] error in
                guard let self, let s, error == nil, !s.udp, self.streams[id] === s else { return }
                s.used += 1
                if s.used >= Self.credit / 2 {
                    s.used = 0
                    self.send(3, id, Self.credit32)
                }
            })
        case 4:
            streams[id] = nil
            s.connection.cancel()
        case 5: s.paused = true
        case 6:
            s.paused = false
            if s.waiting { receive(id, s) }
        default: break
        }
    }

    private func connect(_ id: UInt32, _ m: [UInt8]) {
        guard m.count > 8, streams[id] == nil, id != 0, m[5] == 1 || m[5] == 2,
              let name = String(bytes: m[8...], encoding: .utf8), !Self.isLoopback(name),
              let port = NWEndpoint.Port(rawValue: UInt16(m[6]) | UInt16(m[7]) << 8), port != 0
        else { return send(4, id, Data([0x41])) }
        let udp = m[5] == 2
        let tcp = NWProtocolTCP.Options()
        tcp.noDelay = true
        tcp.connectionTimeout = 30
        let connection = NWConnection(host: .init(name), port: port, using: udp ? .udp : .init(tls: nil, tcp: tcp))
        let s = Stream(connection, udp: udp)
        streams[id] = s
        connection.stateUpdateHandler = { [weak self, weak s] state in
            guard let self, let s, self.streams[id] === s else { return }
            switch state {
            case .ready: self.receive(id, s)
            case .waiting(let e), .failed(let e): self.close(id, Self.reason(e))
            default: break
            }
        }
        connection.start(queue: queue)
    }

    private func receive(_ id: UInt32, _ s: Stream) {
        // Not faster than the page takes it: the rest stays with the host.
        s.waiting = s.paused || outBytes > Self.high
        if s.waiting { return }
        let got = { [weak self, weak s] (data: Data?, _: NWConnection.ContentContext?, complete: Bool, error: NWError?) in
            guard let self, let s, self.streams[id] === s else { return }
            if let data, !data.isEmpty { self.send(2, id, data) }
            if let error { return self.close(id, Self.reason(error)) }
            if complete && !s.udp { return self.close(id, 2) }
            self.receive(id, s)
        }
        if s.udp { s.connection.receiveMessage(completion: got) }
        else { s.connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16, completion: got) }
    }

    private func close(_ id: UInt32, _ reason: UInt8) {
        streams.removeValue(forKey: id)?.connection.cancel()
        send(4, id, Data([reason]))
    }

    private static func isLoopback(_ name: String) -> Bool {
        if name.lowercased() == "localhost" { return true }
        if let v4 = IPv4Address(name) { return v4.isLoopback || v4 == .any }
        if let v6 = IPv6Address(name) { return v6.isLoopback || v6 == .any || v6.asIPv4?.isLoopback == true }
        return false
    }

    private static func reason(_ e: NWError) -> UInt8 {
        switch e {
        case .posix(.ECONNREFUSED): 0x44
        case .posix(.ETIMEDOUT): 0x43
        case .posix(.EHOSTUNREACH), .posix(.ENETUNREACH), .posix(.ENETDOWN), .dns: 0x42
        default: 0x03
        }
    }

    private func send(_ type: UInt8, _ id: UInt32, _ payload: Data) {
        var p = Data(capacity: 5 + payload.count)
        p.append(type)
        withUnsafeBytes(of: id.littleEndian) { p.append(contentsOf: $0) }
        p.append(payload)
        out.append(p)
        outBytes += p.count
        flush()
    }

    /// One call to the page at a time, with all that has come meanwhile.
    private func flush() {
        guard !sending, !out.isEmpty else { return }
        sending = true
        let list = out.map { $0.base64EncodedString() }, mine = session
        out = []
        outBytes = 0
        DispatchQueue.main.async {
            guard let page = self.page else { return }
            page.callAsyncJavaScript("networkPackets(list)", arguments: ["list": list], in: nil, in: .page) { _ in
                self.queue.async {
                    guard self.session == mine else { return }
                    self.sending = false
                    self.flush()
                    for (id, s) in self.streams where s.waiting && !s.paused { self.receive(id, s) }
                }
            }
        }
    }
}
