# Try the system on a spare computer

Boots the whole appliance from a USB drive. It doesn't touch the computer's own disk. Settings are saved on the USB drive.

## What you need

- A USB 3 drive or USB SSD of 32 GB or more. Everything on it is erased. A slow stick makes the first start very long
- A computer with a 64-bit Intel or AMD processor and at least 8 GB of memory. 16 GB is better
- Built-in or PCI network ports. USB network adapters are not used
- A monitor and keyboard

| Network ports | What you can test |
|---|---|
| 1 | Internet, the console menu and the staff console through a tunnel |
| 2 | Also guest Wi-Fi, with an access point on port 2 |
| 3 or more | Also the staff network, which takes the last port |
| 6 | Everything, including TV networks and the management port |

## 1. Build the image

Follow [Build the image](RUNNING_AND_TESTING.md#build-the-image) with your own SSH key and your own `.env`. The admin password in `.env` is the one you sign in with. The image starts on both UEFI and older BIOS computers. **Never lend out the drive**: it holds those passwords.

## 2. Write it to the drive

Use [balenaEtcher](https://etcher.balena.io/): choose `os-image/live-build-config/live-image-amd64.img`, choose the USB drive, check its name and size, then write. It hides the computer's own disk, so it is safer than a typed command.

## 3. Start the computer

1. Plug the internet cable into the first port. Ports are numbered in the order of the board's slots, so it may not be the leftmost. The menu shows which one is connected.
2. Turn **Secure Boot** off in the computer's setup screen. The image isn't signed for it.
3. Choose the USB drive in the boot menu, usually F12, F11, F10 or Esc.
4. Wait up to 20 minutes the first time, while the apps are unpacked. Later starts are quicker.

The screen shows the status menu. Press **5** for the computer's addresses.

## 4. Open the staff console

The internet port only accepts SSH with your key. From your laptop, with the address from the menu:

```bash
ssh -L 3000:localhost:3000 -L 4000:localhost:4000 root@ADDRESS
```

Leave it open and go to `http://localhost:3000/management`. With three or more ports, a laptop on the staff port can open the console on that port's own address instead. The menu lists it.

## 5. What to try

- [ ] The menu appears on the screen, and on the console port if there is one
- [ ] **Device and ports** matches the cables. Unplug one and watch it change
- [ ] Option 2 passes with the internet cable in, and names the failed step without it
- [ ] Hold F12 for 5 seconds: it restarts and keeps the settings
- [ ] Hold F12 for 18 seconds: it restarts empty
- [ ] Guest Wi-Fi sign-in through an access point on port 2
- [ ] Pull the power during use, then start it again

Write down the computer model, its network chips and anything that failed. Real speed can only be measured on the hardware you plan to sell.
