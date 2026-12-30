// SPDX-License-Identifier: 0BSD

import { afterEach, describe, expect, it, vi } from "vitest";
import { useCallAudioDevices } from "../../meshchatx/src/frontend/js/call/useCallAudioDevices.js";

const mediaDevicesDescriptor = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

function stubMediaDevices(value) {
    Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value,
    });
}

afterEach(() => {
    if (mediaDevicesDescriptor) {
        Object.defineProperty(navigator, "mediaDevices", mediaDevicesDescriptor);
    } else {
        Reflect.deleteProperty(navigator, "mediaDevices");
    }
    vi.restoreAllMocks();
});

describe("useCallAudioDevices", () => {
    it("returns null mediaDevices api when getUserMedia is unavailable", () => {
        const devices = useCallAudioDevices();
        stubMediaDevices(undefined);
        expect(devices.getMediaDevicesApi()).toBeNull();
        stubMediaDevices({ enumerateDevices: vi.fn() });
        expect(devices.getMediaDevicesApi()).toBeNull();
        const mediaDevices = { getUserMedia: vi.fn() };
        stubMediaDevices(mediaDevices);
        expect(devices.getMediaDevicesApi()).toBe(mediaDevices);
    });

    it("detects the enumerateDevices api", () => {
        const devices = useCallAudioDevices();
        expect(devices.hasEnumerateDevicesApi(null)).toBe(false);
        expect(devices.hasEnumerateDevicesApi({})).toBe(false);
        expect(devices.hasEnumerateDevicesApi({ enumerateDevices: vi.fn() })).toBe(true);
    });

    it("refreshAudioDevices uses default placeholders when mediaDevices is missing", async () => {
        const devices = useCallAudioDevices();
        stubMediaDevices(undefined);
        await devices.refreshAudioDevices();
        expect(devices.audioInputDevices.value).toEqual([
            { deviceId: "__meshchat_default_in__", kind: "audioinput", label: "Default", groupId: "" },
        ]);
        expect(devices.audioOutputDevices.value).toEqual([
            { deviceId: "__meshchat_default_out__", kind: "audiooutput", label: "Default", groupId: "" },
        ]);
    });

    it("refreshAudioDevices uses default placeholders without enumerateDevices", async () => {
        const devices = useCallAudioDevices();
        stubMediaDevices({ getUserMedia: vi.fn() });
        await devices.refreshAudioDevices();
        expect(devices.audioInputDevices.value[0].deviceId).toBe("__meshchat_default_in__");
        expect(devices.audioOutputDevices.value[0].deviceId).toBe("__meshchat_default_out__");
    });

    it("refreshAudioDevices keeps usable lists and valid selections", async () => {
        const devices = useCallAudioDevices();
        devices.selectedAudioInputId.value = "mic-1";
        devices.selectedAudioOutputId.value = "spk-1";
        stubMediaDevices({
            getUserMedia: vi.fn(),
            enumerateDevices: vi.fn().mockResolvedValue([
                { kind: "audioinput", deviceId: "mic-1", label: "Mic One", groupId: "g1" },
                { kind: "audiooutput", deviceId: "spk-1", label: "Speaker One", groupId: "g2" },
            ]),
        });
        await devices.refreshAudioDevices();
        expect(devices.audioInputDevices.value).toHaveLength(1);
        expect(devices.audioInputDevices.value[0].deviceId).toBe("mic-1");
        expect(devices.audioOutputDevices.value[0].deviceId).toBe("spk-1");
        expect(devices.selectedAudioInputId.value).toBe("mic-1");
        expect(devices.selectedAudioOutputId.value).toBe("spk-1");
    });

    it("refreshAudioDevices resets a stale selection to the first device", async () => {
        const devices = useCallAudioDevices();
        devices.selectedAudioInputId.value = "gone";
        devices.selectedAudioOutputId.value = "gone";
        stubMediaDevices({
            getUserMedia: vi.fn(),
            enumerateDevices: vi.fn().mockResolvedValue([
                { kind: "audioinput", deviceId: "mic-9", label: "Mic Nine", groupId: "g1" },
                { kind: "audiooutput", deviceId: "spk-9", label: "Speaker Nine", groupId: "g2" },
            ]),
        });
        await devices.refreshAudioDevices();
        expect(devices.selectedAudioInputId.value).toBe("mic-9");
        expect(devices.selectedAudioOutputId.value).toBe("spk-9");
    });

    it("refreshAudioDevices keeps default placeholders for pre-permission lists", async () => {
        const devices = useCallAudioDevices();
        stubMediaDevices({
            getUserMedia: vi.fn(),
            enumerateDevices: vi.fn().mockResolvedValue([
                { kind: "audioinput", deviceId: "", label: "", groupId: "" },
                { kind: "audiooutput", deviceId: "", label: "", groupId: "" },
            ]),
        });
        await devices.refreshAudioDevices();
        expect(devices.audioInputDevices.value[0].deviceId).toBe("__meshchat_default_in__");
        expect(devices.audioOutputDevices.value[0].deviceId).toBe("__meshchat_default_out__");
    });

    it("refreshAudioDevices falls back to placeholders and logs on enumerate failure", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const devices = useCallAudioDevices();
        stubMediaDevices({
            getUserMedia: vi.fn(),
            enumerateDevices: vi.fn().mockRejectedValue(new Error("boom")),
        });
        await devices.refreshAudioDevices();
        expect(devices.audioInputDevices.value[0].deviceId).toBe("__meshchat_default_in__");
        expect(devices.audioOutputDevices.value[0].deviceId).toBe("__meshchat_default_out__");
        expect(consoleError).toHaveBeenCalled();
        expect(consoleError.mock.calls[0][0]).toContain("refresh-devices");
    });

    it("pickWebAudioMicConstraints returns bare audio without a real device id", () => {
        const devices = useCallAudioDevices();
        const mediaDevices = { enumerateDevices: vi.fn() };
        devices.selectedAudioInputId.value = null;
        expect(devices.pickWebAudioMicConstraints(mediaDevices)).toEqual({ audio: true });
        devices.selectedAudioInputId.value = "__meshchat_default_in__";
        expect(devices.pickWebAudioMicConstraints(mediaDevices)).toEqual({ audio: true });
    });

    it("pickWebAudioMicConstraints pins a valid device id with processing hints", () => {
        const devices = useCallAudioDevices();
        devices.selectedAudioInputId.value = "mic-1";
        devices.audioInputDevices.value = [{ kind: "audioinput", deviceId: "mic-1" }];
        const constraints = devices.pickWebAudioMicConstraints({ enumerateDevices: vi.fn() });
        expect(constraints).toEqual({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                deviceId: { exact: "mic-1" },
            },
        });
    });

    it("pickWebAudioMicConstraints ignores a device id absent from the list", () => {
        const devices = useCallAudioDevices();
        devices.selectedAudioInputId.value = "stale";
        devices.audioInputDevices.value = [{ kind: "audioinput", deviceId: "mic-1" }];
        expect(devices.pickWebAudioMicConstraints({ enumerateDevices: vi.fn() })).toEqual({ audio: true });
    });

    it("getUserMediaWithMicFallback retries wide open on retryable errors", async () => {
        const devices = useCallAudioDevices();
        vi.spyOn(console, "error").mockImplementation(() => {});
        const err = new Error("not found");
        err.name = "NotFoundError";
        const fakeStream = { id: "stream" };
        const getUserMedia = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce(fakeStream);
        const mediaDevices = { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) };
        devices.selectedAudioInputId.value = "gone";
        devices.audioInputDevices.value = [{ kind: "audioinput", deviceId: "gone" }];
        const stream = await devices.getUserMediaWithMicFallback(mediaDevices);
        expect(stream).toBe(fakeStream);
        expect(getUserMedia).toHaveBeenCalledTimes(2);
        expect(getUserMedia.mock.calls[1][0]).toEqual({ audio: true });
        expect(devices.selectedAudioInputId.value).toBe("__meshchat_default_in__");
    });

    it("getUserMediaWithMicFallback rethrows non-retryable errors", async () => {
        const devices = useCallAudioDevices();
        const err = new Error("denied");
        err.name = "NotAllowedError";
        const getUserMedia = vi.fn().mockRejectedValue(err);
        await expect(devices.getUserMediaWithMicFallback({ getUserMedia, enumerateDevices: vi.fn() })).rejects.toBe(
            err
        );
        expect(getUserMedia).toHaveBeenCalledTimes(1);
    });
    it("selects and names the actual active microphone instead of the first enumerated input", async () => {
        const devices = useCallAudioDevices();
        stubMediaDevices({
            getUserMedia: vi.fn(),
            enumerateDevices: vi.fn().mockResolvedValue([
                { kind: "audioinput", deviceId: "phone", label: "iPhone Microphone" },
                { kind: "audioinput", deviceId: "buds", label: "AirPods" },
            ]),
        });
        await devices.refreshAudioDevices({
            track: { label: "AirPods", getSettings: () => ({ deviceId: "buds" }) },
            autoSelect: true,
        });
        expect(devices.selectedAudioInputId.value).toBe("buds");
        expect(devices.audioOutputDevices.value[0].deviceId).toBe("__meshchat_default_out__");
    });

    it("retains the actual track label with OS-default routing when device IDs are hidden", async () => {
        const devices = useCallAudioDevices();
        stubMediaDevices({ getUserMedia: vi.fn(), enumerateDevices: vi.fn().mockResolvedValue([]) });
        await devices.refreshAudioDevices({ track: { label: "AirPods", getSettings: () => ({}) }, autoSelect: true });
        expect(devices.audioInputDevices.value[0].label).toBe("AirPods");
        expect(devices.selectedAudioInputId.value).toBe("__meshchat_default_in__");
        await devices.refreshAudioDevices({ preserveNames: true });
        expect(devices.audioInputDevices.value[0].label).toBe("AirPods");
    });

    it("discovers named devices while the temporary track is active and then stops it", async () => {
        const devices = useCallAudioDevices();
        let capturing = false;
        const track = {
            label: "AirPods",
            getSettings: () => ({ deviceId: "buds" }),
            stop: vi.fn(() => {
                capturing = false;
            }),
        };
        const getUserMedia = vi.fn(async () => {
            capturing = true;
            return { getAudioTracks: () => [track], getTracks: () => [track] };
        });
        stubMediaDevices({
            getUserMedia,
            enumerateDevices: vi.fn(async () =>
                capturing ? [{ kind: "audioinput", deviceId: "buds", label: "AirPods" }] : []
            ),
        });
        let eligible = false;
        const discovery = devices.createDeviceDiscovery(() => eligible);
        discovery.start();
        expect(getUserMedia).not.toHaveBeenCalled();
        eligible = true;
        try {
            await discovery.refresh();
            expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
            expect(track.stop).toHaveBeenCalledTimes(1);
            expect(capturing).toBe(false);
            expect(devices.selectedAudioInputId.value).toBe("buds");
            await discovery.refresh({ type: "focus" });
            expect(getUserMedia).toHaveBeenCalledTimes(1);
            expect(devices.audioInputDevices.value[0].label).toBe("AirPods");
        } finally {
            discovery.stop();
        }
    });

    it("stops a late permission-probe stream after leaving the phone page", async () => {
        const devices = useCallAudioDevices();
        let resolveStream;
        const getUserMedia = vi.fn(
            () =>
                new Promise((resolve) => {
                    resolveStream = resolve;
                })
        );
        stubMediaDevices({ getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) });
        const track = { label: "AirPods", stop: vi.fn() };
        let eligible = false;
        const discovery = devices.createDeviceDiscovery(() => eligible);
        discovery.start();
        eligible = true;
        const pending = discovery.refresh();
        await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
        discovery.stop();
        resolveStream({ getAudioTracks: () => [track], getTracks: () => [track] });
        await pending;
        expect(track.stop).toHaveBeenCalledTimes(1);
        expect(devices.selectedAudioInputId.value).toBe("__meshchat_default_in__");
    });
    it("does not probe after microphone permission is denied", async () => {
        const descriptor = Object.getOwnPropertyDescriptor(navigator, "permissions");
        Object.defineProperty(navigator, "permissions", {
            configurable: true,
            value: { query: vi.fn().mockResolvedValue({ state: "denied" }) },
        });
        const devices = useCallAudioDevices();
        const getUserMedia = vi.fn();
        stubMediaDevices({ getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) });
        let eligible = false;
        const discovery = devices.createDeviceDiscovery(() => eligible);
        discovery.start();
        eligible = true;
        try {
            await discovery.refresh();
            expect(getUserMedia).not.toHaveBeenCalled();
        } finally {
            discovery.stop();
            if (descriptor) Object.defineProperty(navigator, "permissions", descriptor);
            else Reflect.deleteProperty(navigator, "permissions");
        }
    });

    it("releases an active probe when the phone page becomes ineligible", async () => {
        const devices = useCallAudioDevices();
        const track = { label: "AirPods", getSettings: () => ({}), stop: vi.fn() };
        const getUserMedia = vi.fn().mockResolvedValue({
            getAudioTracks: () => [track],
            getTracks: () => [track],
        });
        let resolveEnumeration;
        const enumerateDevices = vi.fn(
            () =>
                new Promise((resolve) => {
                    resolveEnumeration = resolve;
                })
        );
        stubMediaDevices({ getUserMedia, enumerateDevices });
        let eligible = false;
        const discovery = devices.createDeviceDiscovery(() => eligible);
        discovery.start();
        eligible = true;
        const pending = discovery.refresh();
        try {
            await vi.waitFor(() => expect(enumerateDevices).toHaveBeenCalledTimes(1));
            eligible = false;
            await discovery.refresh();
            expect(track.stop).toHaveBeenCalledTimes(1);
            resolveEnumeration([{ kind: "audioinput", deviceId: "buds", label: "AirPods" }]);
            await pending;
            expect(track.stop).toHaveBeenCalledTimes(1);
            expect(devices.selectedAudioInputId.value).toBe("__meshchat_default_in__");
        } finally {
            discovery.stop();
        }
    });

    it("bounds the time a probe holds the microphone if device enumeration hangs", async () => {
        vi.useFakeTimers();
        const devices = useCallAudioDevices();
        const track = { label: "AirPods", getSettings: () => ({}), stop: vi.fn() };
        stubMediaDevices({
            getUserMedia: vi.fn().mockResolvedValue({ getAudioTracks: () => [track], getTracks: () => [track] }),
            enumerateDevices: vi.fn(() => new Promise(() => {})),
        });
        let eligible = false;
        const discovery = devices.createDeviceDiscovery(() => eligible);
        discovery.start();
        eligible = true;
        const pending = discovery.refresh();
        try {
            await vi.advanceTimersByTimeAsync(1501);
            await pending;
            expect(track.stop).toHaveBeenCalledTimes(1);
        } finally {
            discovery.stop();
            vi.useRealTimers();
        }
    });
});
