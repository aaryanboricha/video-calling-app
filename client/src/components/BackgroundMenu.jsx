import { useRef } from "react";
import { IconCheck, IconUpload } from "./Icons";

export function BackgroundMenu({
  mode,
  customImageUrl,
  isLoading,
  onSelectMode,
  onUploadFile,
  onClose
}) {
  const fileInputRef = useRef(null);

  const handleFileChange = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await onUploadFile(file);
  };

  return (
    <div className="bg-popover" role="dialog" aria-label="Virtual background options">
      <div className="bg-popover-header">
        <span className="bg-popover-title">Background Effects</span>
        <button
          type="button"
          className="popover-close-btn"
          onClick={onClose}
          aria-label="Close background menu"
        >
          ✕
        </button>
      </div>

      <div className="bg-options-list">
        <button
          type="button"
          className={`bg-option-btn ${mode === "none" ? "is-selected" : ""}`}
          onClick={() => onSelectMode("none")}
          disabled={isLoading}
        >
          <span>None</span>
          {mode === "none" && <IconCheck size={14} />}
        </button>

        <button
          type="button"
          className={`bg-option-btn ${mode === "blur" ? "is-selected" : ""}`}
          onClick={() => onSelectMode("blur")}
          disabled={isLoading}
        >
          <span>Background Blur</span>
          {mode === "blur" && <IconCheck size={14} />}
        </button>

        {customImageUrl && (
          <button
            type="button"
            className={`bg-option-btn ${mode === "image" ? "is-selected" : ""}`}
            onClick={() => onSelectMode("image")}
            disabled={isLoading}
          >
            <span className="bg-thumb-row">
              <img src={customImageUrl} alt="Uploaded background" className="bg-thumb" />
              <span>Custom Image</span>
            </span>
            {mode === "image" && <IconCheck size={14} />}
          </button>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="sr-only-input"
        />

        <button
          type="button"
          className="bg-upload-btn"
          onClick={() => fileInputRef.current?.click()}
          disabled={isLoading}
        >
          <IconUpload size={14} />
          <span>{isLoading ? "Applying..." : "Upload Background Image"}</span>
        </button>
      </div>
    </div>
  );
}

