// Two gateway disks, one independent traffic generator with isolated virtual switches.
// There is no attachment to a physical, host, bridged or NAT interface.
import Foundation
import Virtualization
import Darwin

func file(_ name: String) -> URL { URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(name) }
func cable() throws -> [FileHandle] {
    var pair = [Int32](repeating: -1, count: 2)
    guard socketpair(AF_UNIX, SOCK_DGRAM, 0, &pair) == 0 else { throw POSIXError(.EIO) }
    return pair.map { FileHandle(fileDescriptor: $0, closeOnDealloc: true) }
}
let aw = try cable(), al = try cable(), bw = try cable(), bl = try cable(), link = try cable()
let roles = ["a","b","clients"]
let cables = [[aw[0],al[0],link[0]], [bw[0],bl[0],link[1]], [aw[1],al[1],bw[1],bl[1]]]
var guests: [VZVirtualMachine] = []
for (i, role) in roles.enumerated() {
    let config = VZVirtualMachineConfiguration()
    config.cpuCount = 3
    config.memorySize = UInt64(i == 2 ? 1536 : 4608) * 1024 * 1024
    let loader = VZLinuxBootLoader(kernelURL: file("kernel"))
    loader.initialRamdiskURL = file("initrd-apple")
    loader.commandLine = "root=/dev/vda rw console=tty0 systemd.mask=serial-getty@hvc0.service fsck.mode=skip net.ifnames=0 apparmor=0 peak=" + role
    config.bootLoader = loader
    let disk = file(role + ".raw")
    try FileManager.default.copyItem(at: file("root.ext4").resolvingSymlinksInPath(), to: disk)
    config.storageDevices = try [disk, file("test.tar")].map { url in
        VZVirtioBlockDeviceConfiguration(attachment: try VZDiskImageStorageDeviceAttachment(url: url, readOnly: url != disk))
    }
    let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
    serial.attachment = try VZFileSerialPortAttachment(url: file(role + ".log"), append: true)
    config.serialPorts = [serial]
    config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    config.networkDevices = cables[i].enumerated().map { j, handle in
        let nic = VZVirtioNetworkDeviceConfiguration()
        nic.macAddress = VZMACAddress(string: "52:54:00:00:0\(i):0\(j)")!
        nic.attachment = VZFileHandleNetworkDeviceAttachment(fileHandle: handle)
        return nic
    }
    try config.validate()
    guests.append(VZVirtualMachine(configuration: config))
}
func boot(_ i: Int) {
    print("Boot",roles[i]); fflush(stdout)
    guests[i].start { result in
        if case let .failure(error) = result { print(error); exit(1) }
    }
}
func cut(_ i: Int) {
    print("Hard power cut",roles[i]); fflush(stdout)
    guests[i].stop { error in
        if let error = error { print(error); exit(1) }
    }
}
for i in [0,1,2] { boot(i) }
let check = DispatchSource.makeTimerSource(queue: .main)
check.schedule(deadline: .now() + 2, repeating: .milliseconds(200))
var stage = 0
check.setEventHandler {
    let log = roles.map { String(decoding:(try? Data(contentsOf:file($0+".log"))) ?? Data(), as:UTF8.self) }
    if guests.contains(where: { $0.state == .error }) || log.contains(where: {$0.contains("HA FAILED")}) {
        print("Failure at stage",stage); exit(1)
    }
    switch stage {
    case 0 where log[1].contains("HA SYNC 7") && log[2].contains("HA VERIFIED 7"): cut(0); stage = 1
    case 1 where guests[0].state == .stopped && log[1].contains("HA OWNER 8"): boot(0); stage = 2
    case 2 where log[0].contains("HA SYNC 8") && log[2].contains("HA VERIFIED 8"): cut(1); stage = 3
    case 3 where guests[1].state == .stopped && log[0].contains("HA OWNER 9"): boot(1); stage = 4
    case 4 where log[1].contains("HA SYNC 9") && log[2].contains("HA VERIFIED 9"):
        print("HA PASS — both disks restarted and the recovered standby synchronized"); exit(0)
    default: break
    }
}
check.resume()
DispatchQueue.main.asyncAfter(deadline: .now() + 260) { print("HA timeout at stage",stage); exit(1) }
RunLoop.main.run()
