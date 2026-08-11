import Darwin
import Foundation

enum NetworkInterfaceScanner {
    private static let ignoredPrefixes = ["lo", "awdl", "llw", "utun", "bridge", "gif", "stf"]

    static func listInterfaces() -> [NetworkInterface] {
        var result: [NetworkInterface] = []
        var addrList: UnsafeMutablePointer<ifaddrs>?

        guard getifaddrs(&addrList) == 0, let firstAddr = addrList else {
            return result
        }
        defer { freeifaddrs(addrList) }

        for cursor in sequence(first: firstAddr, next: { $0.pointee.ifa_next }) {
            let flags = Int32(cursor.pointee.ifa_flags)
            guard flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0 else { continue }

            guard let addr = cursor.pointee.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else {
                continue
            }

            let name = String(cString: cursor.pointee.ifa_name)
            guard !ignoredPrefixes.contains(where: { name.hasPrefix($0) }) else { continue }

            guard let address = ipv4Address(from: addr) else { continue }

            result.append(
                NetworkInterface(
                    id: name,
                    name: displayName(for: name),
                    address: address,
                    type: interfaceType(for: name)
                )
            )
        }

        return result
    }

    private static func ipv4Address(from sockaddr: UnsafeMutablePointer<sockaddr>) -> String? {
        var hostBuffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
        let result = getnameinfo(
            sockaddr,
            socklen_t(sockaddr.pointee.sa_len),
            &hostBuffer,
            socklen_t(hostBuffer.count),
            nil,
            0,
            NI_NUMERICHOST
        )
        guard result == 0 else { return nil }
        return hostBuffer.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
    }

    private static func interfaceType(for name: String) -> InterfaceType {
        if name == "en0" {
            return .wifi
        }
        if name.hasPrefix("en") {
            return .ethernet
        }
        return .other
    }

    private static func displayName(for name: String) -> String {
        switch interfaceType(for: name) {
        case .wifi: return "Wi-Fi"
        case .ethernet: return "Ethernet"
        case .other: return name
        }
    }
}
