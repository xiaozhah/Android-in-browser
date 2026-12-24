// The browser devices of the SDK plus the player's disk kinds (pack.ts).
import { extendDevices, type DeviceRegistry } from "../../js/core/devices.ts";
import { webDevices } from "../../js/web/devices.ts";
import { bakeDisk, imageDisk, packDisk } from "./pack.ts";

export const playerDevices: DeviceRegistry = extendDevices(webDevices, { disks: { bake: bakeDisk, pack: packDisk, image: imageDisk } });
