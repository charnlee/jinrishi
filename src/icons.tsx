import type { ReactNode } from 'react';

const Svg = ({ size = 22, children, sw = 1.5 }: { size?: number; children: ReactNode; sw?: number }) => (
	<svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round">
		{children}
	</svg>
);

export const IconTodo = () => (
	<Svg>
		<path d="M4 6.5l1.8 1.8L9 5M4 12.5l1.8 1.8L9 11M4 18.5l1.8 1.8L9 17M12.5 7H20M12.5 13H20M12.5 19H20" />
	</Svg>
);
export const IconChat = () => (
	<Svg>
		<path d="M4.5 5.5h15v10.5h-8l-4 3.5v-3.5h-3z" />
	</Svg>
);
export const IconSettings = () => (
	<Svg>
		<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" />
		<circle cx="15" cy="7" r="2" />
		<circle cx="9" cy="12" r="2" />
		<circle cx="17" cy="17" r="2" />
	</Svg>
);
export const IconTheme = () => (
	<Svg>
		<circle cx="12" cy="12" r="8" />
		<path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
	</Svg>
);
export const IconPlus = () => (
	<Svg size={16} sw={1.8}>
		<path d="M12 5v14M5 12h14" />
	</Svg>
);
export const IconClose = () => (
	<Svg size={16} sw={1.8}>
		<path d="M6 6l12 12M18 6L6 18" />
	</Svg>
);
export const IconLeft = () => (
	<Svg size={16} sw={1.8}>
		<path d="M14.5 6l-6 6 6 6" />
	</Svg>
);
export const IconRight = () => (
	<Svg size={16} sw={1.8}>
		<path d="M9.5 6l6 6-6 6" />
	</Svg>
);
export const IconCheck = ({ size = 11 }: { size?: number }) => (
	<svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12" fill="none">
		<path d="M2.5 6.4l2.3 2.3 4.7-5.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
);
export const IconCross = () => (
	<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
		<path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
	</svg>
);
export const IconAlert = () => (
	<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none">
		<path d="M6 1.5l5 9H1zM6 5v2.5M6 9v.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
	</svg>
);
export const IconArrowUp = () => (
	<Svg size={16} sw={2}>
		<path d="M12 19V5M6 11l6-6 6 6" />
	</Svg>
);
export const IconStop = () => (
	<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
		<rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="currentColor" />
	</svg>
);
export const IconTrash = () => (
	<Svg size={15} sw={1.6}>
		<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 11v5M13.5 11v5" />
	</Svg>
);
export const IconChevron = () => (
	<Svg size={12} sw={2}>
		<path d="M9 6l6 6-6 6" />
	</Svg>
);
export const IconSpark = () => (
	<Svg size={15} sw={1.6}>
		<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3zM19 16v4M17 18h4" />
	</Svg>
);
export const IconDoc = () => (
	<Svg size={22}>
		<path d="M6.5 3.5h7.5l4 4v13h-11.5zM14 3.5v4h4M9.5 12h5.5M9.5 16h5.5" />
	</Svg>
);
export const IconSun = () => (
	<Svg size={18} sw={1.6}>
		<circle cx="12" cy="12" r="4" />
		<path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" />
	</Svg>
);
export const IconMoon = () => (
	<Svg size={18} sw={1.6}>
		<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
	</Svg>
);
export const IconImage = () => (
	<Svg size={16}>
		<rect x="4" y="5" width="16" height="14" rx="2" />
		<circle cx="9" cy="10" r="1.5" />
		<path d="M20 16l-4.5-4.5L7 19" />
	</Svg>
);
export const IconPaperclip = () => (
	<Svg size={16}>
		<path d="M19 11.5l-6.8 6.8a4.5 4.5 0 0 1-6.4-6.4l7.4-7.4a3 3 0 0 1 4.2 4.2l-7.3 7.3a1.5 1.5 0 0 1-2.1-2.1l6.6-6.6" />
	</Svg>
);
export const IconAdd = ({ size = 18 }: { size?: number }) => (
	<Svg size={size} sw={1.8}>
		<path d="M12 5v14M5 12h14" />
	</Svg>
);
export const IconCopy = () => (
	<Svg size={14} sw={1.7}>
		<path d="M9 9h10v11H9zM15 9V4H5v11h4" />
	</Svg>
);
export const IconRetry = () => (
	<Svg size={14} sw={1.7}>
		<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4" />
	</Svg>
);
export const IconUndo = () => (
	<Svg size={14} sw={1.7}>
		<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />
	</Svg>
);
