import React, { useState } from 'react';

export const MOUNT_OLYMPUS_LOGO_ASSET =
  '/assets/aistudio/Gemini_Generated_Image_mxotlqmxotlqmxot_d870f561.png';

interface MountOlympusLogoProps {
  size?: number;
  className?: string;
}

/**
 * Mount Olympus Cyber-Pantheon Emblem:
 * Displays the attached Mount Olympus emblem asset (`/assets/aistudio/Gemini_Generated_Image_mxotlqmxotlqmxot_d870f561.png`)
 * backed by a crisp vector SVG representation of the cyan Ionic column capital, Mount Olympus peak,
 * Greek meander shield border, and golden lightning bolt so it renders cleanly at all UI and icon sizes.
 */
export const MountOlympusLogo: React.FC<MountOlympusLogoProps> = ({
  size = 32,
  className = '',
}) => {
  const [imgError, setImgError] = useState(false);

  const sizeClass =
    size <= 24
      ? 'w-6 h-6'
      : size <= 28
        ? 'w-7 h-7'
        : size <= 32
          ? 'w-8 h-8'
          : size <= 36
            ? 'w-9 h-9'
            : 'w-10 h-10';

  return (
    <span
      data-testid="mount-olympus-logo"
      className={`relative inline-flex items-center justify-center ${sizeClass} rounded-lg overflow-hidden bg-[#070B14] border border-cyan-400/45 shadow-[0_0_14px_rgba(34,211,238,0.28)] shrink-0 ${className}`}
    >
      {!imgError ? (
        <img
          src={MOUNT_OLYMPUS_LOGO_ASSET}
          alt="Project Tartarus — Mount Olympus Emblem"
          width={size}
          height={size}
          onError={() => setImgError(true)}
          className="w-full h-full object-cover select-none"
        />
      ) : (
        <svg
          viewBox="0 0 64 64"
          width={size}
          height={size}
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-label="Mount Olympus Emblem"
        >
          {/* Outer Greek Meander Shield Frame */}
          <path
            d="M32 4L54 14V36L32 60L10 36V14L32 4Z"
            fill="#070B14"
            stroke="#22D3EE"
            strokeWidth="2.5"
          />
          {/* Mount Olympus Jagged Peak */}
          <path
            d="M19 23L27 13L32 10L38 14L45 23H19Z"
            fill="#0284C7"
            stroke="#38BDF8"
            strokeWidth="1.75"
          />
          {/* Classical Ionic Column Capital & Fluted Shaft */}
          <rect
            x="17"
            y="24"
            width="30"
            height="4"
            rx="1"
            fill="#38BDF8"
          />
          <circle
            cx="18"
            cy="32"
            r="4.5"
            fill="#0369A1"
            stroke="#38BDF8"
            strokeWidth="2"
          />
          <circle
            cx="46"
            cy="32"
            r="4.5"
            fill="#0369A1"
            stroke="#38BDF8"
            strokeWidth="2"
          />
          <path
            d="M22 37H42V52L32 58L22 52V37Z"
            fill="#0369A1"
            stroke="#38BDF8"
            strokeWidth="1.5"
          />
          {/* Golden Zeus Lightning Bolt */}
          <path
            d="M37 15L23 35H32L26 51L42 30H33L37 15Z"
            fill="#FACC15"
            stroke="#090D16"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </span>
  );
};
