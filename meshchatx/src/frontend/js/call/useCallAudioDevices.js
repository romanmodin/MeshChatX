// @ts-check
// SPDX-License-Identifier: 0BSD

import { ref } from "vue";
import { queryMicrophonePermissionState } from "../webAudioMicPermission.js";

/**
 * Audio device enumeration and selection state for CallPage: browser
 * mediaDevices discovery, default-device placeholders, selected mic and
 * speaker ids, mic getUserMedia constraint picking, and the shared
 * web-audio failure logger the host also uses from its lifecycle code.
 *
 * The host keeps permission prompts, the WebSocket audio lifecycle, and
 * remote playback. It reads selectedAudioInputId when building the
 * capture graph and applies selectedAudioOutputId via setSinkId.
 */
export function useCallAudioDevices() {
    const defaultIn = { deviceId: "__meshchat_default_in__", kind: "audioinput", label: "Default", groupId: "" };
    const defaultOut = { deviceId: "__meshchat_default_out__", kind: "audiooutput", label: "Default", groupId: "" };
    const audioInputDevices = ref([defaultIn]);
    const audioOutputDevices = ref([defaultOut]);
    const selectedAudioInputId = ref(defaultIn.deviceId);
    const selectedAudioOutputId = ref(defaultOut.deviceId);
    let refreshGeneration = 0;

    function getMediaDevicesApi() {
        const mediaDevices = navigator?.mediaDevices;
        if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
            return null;
        }
        return mediaDevices;
    }

    function hasEnumerateDevicesApi(mediaDevices) {
        return Boolean(mediaDevices && typeof mediaDevices.enumerateDevices === "function");
    }

    function logWebAudioFailure(stage, error) {
        const appImage = Boolean(
            window.desktop && typeof navigator?.userAgent === "string" && navigator.userAgent.includes("AppImage")
        );
        console.error(
            `[CallPage:web-audio] ${stage}`,
            {
                isDesktop: Boolean(window.desktop),
                isAppImage: appImage,
                userAgent: navigator?.userAgent || "unknown",
            },
            error
        );
    }

    function pickWebAudioMicConstraints(mediaDevices) {
        const processingHints = {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
        };
        const canEnumerate = hasEnumerateDevicesApi(mediaDevices);
        const validIds = canEnumerate
            ? new Set(
                  (audioInputDevices.value || [])
                      .filter((d) => d.kind === "audioinput" && d.deviceId)
                      .map((d) => d.deviceId)
              )
            : new Set();
        const sid = selectedAudioInputId.value;
        // Bare audio unless a post-permission device id is selected.
        // Processing flags or deviceId.exact before the prompt yield
        // NotFoundError on Brave and Chromium with no permission dialog.
        if (!sid || sid === "__meshchat_default_in__") {
            return { audio: true };
        }
        const id = validIds.has(sid) ? sid : null;
        return id ? { audio: { ...processingHints, deviceId: { exact: id } } } : { audio: true };
    }

    async function getUserMediaWithMicFallback(mediaDevices) {
        const constraints = pickWebAudioMicConstraints(mediaDevices);
        try {
            return await mediaDevices.getUserMedia(constraints);
        } catch (e) {
            const retryable =
                e?.name === "NotFoundError" || e?.name === "OverconstrainedError" || e?.name === "NotReadableError";
            if (!retryable) {
                throw e;
            }
            // Stale exact deviceId, Brave pre-permission device lists, or busy device.
            // Wide-open audio is what actually triggers the browser permission prompt.
            selectedAudioInputId.value = "__meshchat_default_in__";
            logWebAudioFailure("getUserMedia-fallback-wide", e);
            return await mediaDevices.getUserMedia({ audio: true });
        }
    }

    /**
     * Browser labels may disappear again after the permission probe has stopped.
     * Preserve the last known list on passive refreshes, but never invent a named
     * audio output. The OS audio route remains the fallback.
     * @param {{track?: MediaStreamTrack, autoSelect?: boolean, preserveNames?: boolean, isCurrent?: () => boolean}} [options]
     */
    async function refreshAudioDevices(options = {}) {
        const generation = ++refreshGeneration;
        const track = options.track;
        const label = track?.label || "";
        const trackId = track?.getSettings?.()?.deviceId;
        const inputFallback = label ? { ...defaultIn, label } : defaultIn;
        let devices = [];
        try {
            const mediaDevices = getMediaDevicesApi();
            if (hasEnumerateDevicesApi(mediaDevices)) {
                devices = await mediaDevices.enumerateDevices();
            }
        } catch (error) {
            logWebAudioFailure("refresh-devices", error);
        }
        if (generation !== refreshGeneration || (options.isCurrent && !options.isCurrent())) return;

        const usable = (device) => Boolean(device.deviceId?.trim() && device.label);
        let inputs = devices.filter((device) => device.kind === "audioinput" && usable(device));
        let outputs = devices.filter((device) => device.kind === "audiooutput" && usable(device));
        const actualInput = track
            ? inputs.find((device) => trackId && device.deviceId === trackId) ||
              inputs.find((device) => label && device.label === label)
            : undefined;
        // Some browsers expose a live track label but no device ID. Keep the
        // default ID in that case so capture still follows the OS's routing.
        if (track && label && !actualInput) inputs = [inputFallback, ...inputs];
        if (!inputs.length) inputs = options.preserveNames ? audioInputDevices.value : [inputFallback];
        if (!outputs.length) outputs = options.preserveNames ? audioOutputDevices.value : [defaultOut];

        audioInputDevices.value = inputs;
        audioOutputDevices.value = outputs;
        if (track && options.autoSelect && (actualInput || label)) {
            selectedAudioInputId.value = actualInput?.deviceId || inputFallback.deviceId;
        } else if (!inputs.some((device) => device.deviceId === selectedAudioInputId.value)) {
            selectedAudioInputId.value = inputs[0]?.deviceId || defaultIn.deviceId;
        }
        if (!outputs.some((device) => device.deviceId === selectedAudioOutputId.value)) {
            selectedAudioOutputId.value = outputs[0]?.deviceId || defaultOut.deviceId;
        }
    }

    /**
     * A short, local permission probe for the visible, idle browser Phone tab.
     * No AudioContext, recording, socket, or processing pipeline is created.
     * @param {() => boolean} isEligible
     */
    function createDeviceDiscovery(isEligible) {
        let mounted = false;
        let attempted = false;
        let pending = false;
        let generation = 0;
        let lastProbeAt = 0;
        const releasedStreams = new WeakSet();
        /** @type {MediaStream | null} */
        let probeStream = null;
        /** @type {MediaDevices | null} */
        let observedMedia = null;

        function release(stream) {
            if (!stream || releasedStreams.has(stream)) return;
            releasedStreams.add(stream);
            for (const track of stream.getTracks()) {
                try {
                    track.stop();
                } catch {
                    // Continue releasing all tracks.
                }
            }
        }

        function cancel() {
            generation++;
            release(probeStream);
            probeStream = null;
        }

        function eligible() {
            return mounted && isEligible() && document.visibilityState !== "hidden";
        }

        async function refresh(event) {
            if (!eligible()) {
                cancel();
                return;
            }
            if (pending) return;
            const media = getMediaDevicesApi();
            const deviceChanged = event?.type === "devicechange" && Date.now() - lastProbeAt > 5000;
            if (!media || window.isSecureContext === false || (attempted && !deviceChanged)) {
                await refreshAudioDevices({ preserveNames: true });
                return;
            }
            pending = true;
            const current = ++generation;
            const isCurrent = () => generation === current && eligible();
            let stream = null;
            let timer;
            try {
                const permission = await queryMicrophonePermissionState();
                if (!isCurrent()) return;
                if (permission === "denied" || (attempted && permission !== "granted")) {
                    await refreshAudioDevices({ preserveNames: true, isCurrent });
                    return;
                }
                attempted = true;
                stream = await media.getUserMedia({ audio: true });
                if (!isCurrent()) return;
                probeStream = stream;
                // Enumerate before stopping: WebKit can hide labels again as soon
                // as the track is released. Bound the time spent holding a track.
                await Promise.race([
                    refreshAudioDevices({ track: stream.getAudioTracks()[0], autoSelect: true, isCurrent }),
                    new Promise((resolve) => {
                        timer = setTimeout(resolve, 1500);
                    }),
                ]);
            } catch (error) {
                release(stream);
                if (probeStream === stream) probeStream = null;
                if (isCurrent()) {
                    logWebAudioFailure("automatic-device-discovery", error);
                    await refreshAudioDevices({ preserveNames: true, isCurrent });
                }
            } finally {
                clearTimeout(timer);
                if (generation === current) generation++;
                lastProbeAt = Date.now();
                // A pending permission request may resolve after cancellation.
                // In that case the new stream still needs to be released.
                if (probeStream === stream) probeStream = null;
                release(stream);
                pending = false;
            }
        }

        function start() {
            if (mounted) return;
            mounted = true;
            observedMedia = getMediaDevicesApi();
            observedMedia?.addEventListener?.("devicechange", refresh);
            document.addEventListener("visibilitychange", refresh);
            window.addEventListener("focus", refresh);
            void refresh();
        }

        function stop() {
            mounted = false;
            cancel();
            observedMedia?.removeEventListener?.("devicechange", refresh);
            observedMedia = null;
            document.removeEventListener("visibilitychange", refresh);
            window.removeEventListener("focus", refresh);
        }

        return { start, stop, refresh };
    }

    return {
        audioInputDevices,
        audioOutputDevices,
        selectedAudioInputId,
        selectedAudioOutputId,
        getMediaDevicesApi,
        hasEnumerateDevicesApi,
        logWebAudioFailure,
        pickWebAudioMicConstraints,
        getUserMediaWithMicFallback,
        refreshAudioDevices,
        createDeviceDiscovery,
    };
}
