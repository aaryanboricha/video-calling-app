import { useEffect, useRef } from "react";
import { IconMic, IconMicOff, IconScreenShare, IconVideoOff } from "./Icons";

export function VideoTile({
  name,
  initials,
  stream,
  muted = false,
  isAudioMuted = false,
  isVideoOff = false,
  isScreenSharing = false,
  hasVideoStream = false,
  showMediaIndicators = true,
  placeholderTitle,
  placeholderSubtitle,
  shareLabel = "Sharing screen"
}) {
  const videoRef = useRef(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    if (el.srcObject !== stream) {
      el.srcObject = stream || null;
    }

    if (stream) {
      el.play?.().catch((err) => {
        console.warn("Video playback warning:", err);
      });
    }
  }, [stream]);

  const showPlaceholder = !isScreenSharing && (isVideoOff || !hasVideoStream);

  return (
    <section className={`video-tile ${isScreenSharing ? "is-sharing" : ""}`}>
      <video
        ref={videoRef}
        autoPlay
        muted={muted}
        playsInline
        className={`video-element ${showPlaceholder ? "is-hidden" : ""}`}
      />

      {showPlaceholder && (
        <div className="video-placeholder">
          <div className="avatar-circle">{initials}</div>
          <p className="placeholder-title">{placeholderTitle}</p>
          <p className="placeholder-subtext">{placeholderSubtitle}</p>
        </div>
      )}

      {isScreenSharing && (
        <div className="tile-top-badge">
          <IconScreenShare size={13} />
          <span>{shareLabel}</span>
        </div>
      )}

      <div className="tile-overlay">
        <span>{name}</span>
        {showMediaIndicators && (
          <>
            <span
              className={`mic-indicator ${isAudioMuted ? "is-muted" : ""}`}
              title={isAudioMuted ? "Microphone muted" : "Microphone active"}
            >
              {isAudioMuted ? <IconMicOff size={14} /> : <IconMic size={14} />}
            </span>
            {isVideoOff && (
              <span className="cam-indicator is-off" title="Camera off">
                <IconVideoOff size={14} />
              </span>
            )}
          </>
        )}
      </div>
    </section>
  );
}
