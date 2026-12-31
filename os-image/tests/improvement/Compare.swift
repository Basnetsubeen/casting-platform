// Boot fresh copies of the local Debian fixture. No host or external interfaces.
import Foundation
import Virtualization
import Darwin

func file(_ name: String) -> URL { URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent(name) }
let roles = ["baseline","candidate"]
var guests = [VZVirtualMachine]()
for role in roles {
    let config = VZVirtualMachineConfiguration()
    config.cpuCount = 2
    config.memorySize = 1024 * 1024 * 1024
    let loader = VZLinuxBootLoader(kernelURL: file("kernel"))
    loader.initialRamdiskURL = file("initrd-apple")
    loader.commandLine = "root=/dev/vda rw console=tty0 systemd.mask=serial-getty@hvc0.service fsck.mode=skip net.ifnames=0 review=" + role
    config.bootLoader = loader
    let disk = file(role + ".raw")
    try FileManager.default.copyItem(at: file("root.ext4").resolvingSymlinksInPath(), to: disk)
    config.storageDevices = try [disk, file("test.tar")].map { url in
        VZVirtioBlockDeviceConfiguration(attachment: try VZDiskImageStorageDeviceAttachment(url: url, readOnly: url != disk))
    }
    let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
    serial.attachment = try VZFileSerialPortAttachment(url: file(role + ".log"), append: false)
    config.serialPorts = [serial]
    config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    try config.validate()
    guests.append(VZVirtualMachine(configuration: config))
}
for vm in guests {
    vm.start { result in
        if case let .failure(error) = result { print(error); exit(1) }
    }
}
let check = DispatchSource.makeTimerSource(queue:.main)
check.schedule(deadline:.now()+2,repeating:.milliseconds(300))
check.setEventHandler {
    let logs = roles.map { String(decoding:(try? Data(contentsOf:file($0+".log"))) ?? Data(),as:UTF8.self) }
    if logs.contains(where: {$0.contains("REVIEW FAILED")}) {exit(1)}
    if logs.allSatisfy({$0.contains("REVIEW COMPLETE")}) {exit(0)}
}
check.resume()
DispatchQueue.main.asyncAfter(deadline:.now()+120){exit(2)}
RunLoop.main.run()
