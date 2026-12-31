// macOS on Apple silicon. Private boot disk and data disk, no network devices.
import Foundation
import Virtualization
import Darwin

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
func file(_ name: String) -> URL { root.appendingPathComponent(name) }
let config = VZVirtualMachineConfiguration()
config.cpuCount = 2
config.memorySize = 1536 * 1024 * 1024
let loader = VZLinuxBootLoader(kernelURL: file("kernel"))
loader.initialRamdiskURL = file("initrd-apple")
loader.commandLine = "root=/dev/vda rw console=tty0 systemd.mask=serial-getty@hvc0.service fsck.mode=skip net.ifnames=0 apparmor=0 role=edge aurora_workload_lab"
config.bootLoader = loader
config.storageDevices = try ["boot.raw", "test.tar", "../data.raw"].map { name in
    let disk = try VZDiskImageStorageDeviceAttachment(url: file(name),
        readOnly: name.hasSuffix(".tar"), cachingMode: .uncached, synchronizationMode: .full)
    return VZVirtioBlockDeviceConfiguration(attachment: disk)
}
let serial = VZVirtioConsoleDeviceSerialPortConfiguration()
serial.attachment = try VZFileSerialPortAttachment(url: file("serial.log"), append: false)
config.serialPorts = [serial]
config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
let fs = VZVirtioFileSystemDeviceConfiguration(tag: "workloads")
fs.share = VZSingleDirectoryShare(directory: VZSharedDirectory(url: file("../../spool").standardizedFileURL, readOnly: false))
config.directorySharingDevices = [fs]
let security = file("../../security").standardizedFileURL
if FileManager.default.fileExists(atPath: security.path) {
    let share = VZVirtioFileSystemDeviceConfiguration(tag: "security")
    share.share = VZSingleDirectoryShare(directory: VZSharedDirectory(url: security, readOnly: true))
    config.directorySharingDevices = [fs, share]
}
try config.validate()
let vm = VZVirtualMachine(configuration: config)
vm.start { result in
    if case let .failure(error) = result { print(error); exit(1) }
}
let watchdog = DispatchSource.makeTimerSource(queue: .main)
watchdog.schedule(deadline: .now() + 2, repeating: 1)
watchdog.setEventHandler {
    if vm.state == .error { print("VM error"); exit(1) }
    if vm.state == .stopped { exit(0) }
}
watchdog.resume()
RunLoop.main.run()