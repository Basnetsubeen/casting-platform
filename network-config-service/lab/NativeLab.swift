// macOS arm64. All virtual cables end at another VM. No host NIC or port forwarding.
import Foundation
import Virtualization
import Darwin

let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
func file(_ name: String) -> URL { cwd.appendingPathComponent(name) }
func cable() throws -> [FileHandle] {
    var pair = [Int32](repeating: -1, count: 2)
    guard socketpair(AF_UNIX, SOCK_DGRAM, 0, &pair) == 0 else { throw POSIXError(.EIO) }
    return pair.map { FileHandle(fileDescriptor: $0, closeOnDealloc: true) }
}
let primary = try cable(), spare = try cable()
// A shared upstream VM can keep the very same sockets open across both WANs.
let dual = CommandLine.arguments.contains("--dual")
let paired = CommandLine.arguments.contains("--pair")
let a = try cable(), b = try cable()
let roles = paired ? ["peer", "alpha", "beta", "edge"] : dual ? ["peer", "edge"] : ["peer", "backup", "edge"]
let cables = paired ? [[primary[0], spare[0], a[0], b[0]], [a[1]], [b[1]], [primary[1], spare[1]]] : dual ? [[primary[0], spare[0]], [primary[1], spare[1]]] :
    [[primary[0]], [spare[0]], [primary[1], spare[1]]]
let scratch = file(CommandLine.arguments[1])
var guests: [VZVirtualMachine] = []
for (i, role) in roles.enumerated() {
    let config = VZVirtualMachineConfiguration()
    config.cpuCount = 2
    config.memorySize = UInt64(dual ? (role == "edge" ? 1536 : 768) : (role == "edge" ? 768 : 512)) * 1024 * 1024
    let loader = VZLinuxBootLoader(kernelURL: file("kernel"))
    loader.initialRamdiskURL = file("initrd-apple")
    loader.commandLine = "root=/dev/vda rw console=tty0 systemd.mask=serial-getty@hvc0.service fsck.mode=skip net.ifnames=0 apparmor=0 role=" + role + (dual ? " aurora_wire_test" : "")
    config.bootLoader = loader
    let disk = scratch.appendingPathComponent(role + ".raw")
    try FileManager.default.copyItem(at: file("root.ext4"), to: disk)
    config.storageDevices = try [disk, file("test.tar")].map { url in
        VZVirtioBlockDeviceConfiguration(attachment: try VZDiskImageStorageDeviceAttachment(url: url, readOnly: url != disk))
    }
    let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
    serial.attachment = try VZFileSerialPortAttachment(url: file(role + ".log"), append: false)
    config.serialPorts = [serial]
    config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    config.networkDevices = cables[i].enumerated().map { j, handle in
        let nic = VZVirtioNetworkDeviceConfiguration()
        nic.macAddress = VZMACAddress(string: paired ? String(format: "52:54:00:00:01:%02x", i*5+j+1) : "52:54:00:00:01:0\((dual ? i*2 : i)+j+1)")!
        nic.attachment = VZFileHandleNetworkDeviceAttachment(fileHandle: handle)
        return nic
    }
    try config.validate()
    guests.append(VZVirtualMachine(configuration: config))
}
for guest in guests {
    guest.start { result in
        if case let .failure(error) = result { print(error); exit(1) }
    }
}
let watchdog = DispatchSource.makeTimerSource(queue: .main)
watchdog.schedule(deadline: .now() + 2, repeating: paired ? 0.1 : 1)
var cut = Set<Int>()
watchdog.setEventHandler {
    if let log=try? Data(contentsOf: file("edge.log")),String(decoding:log,as:UTF8.self).components(separatedBy:"Lab boot").count>2 {print("Repeated boot");exit(1)}
    // A console marker requests abrupt virtual power loss, never guest shutdown.
    if paired, let data = try? Data(contentsOf: file("edge.log")) {
        let events = String(decoding: data, as: UTF8.self)
        for index in [1, 2] where !cut.contains(index) && events.contains("LAB poweroff " + roles[index]) {
            cut.insert(index)
            let vm = guests[index]
            vm.stop { error in
                if let error = error { print(error); exit(1) }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                    vm.start { result in
                        if case let .failure(error) = result { print(error); exit(1) }
                    }
                }
            }
        }
    }
    if guests.contains(where: { $0.state == .error }) { print("VM error"); exit(1) }
    if guests.last?.state == .stopped {
        let text = (try? Data(contentsOf: file("edge.log"))) ?? Data()
        exit(String(decoding: text, as: UTF8.self).contains("LAB PASS") ? 0 : 1)
    }
}
watchdog.resume()
DispatchQueue.main.asyncAfter(deadline: .now() + 540) { print("Lab timeout"); exit(1) }
RunLoop.main.run()
