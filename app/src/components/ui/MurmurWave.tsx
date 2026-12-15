import type { SVGProps } from 'react';

/** One continuous stroke, shared by the app mark and the compact voice meter. */
export function MurmurWave({ className = '', ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" className={`murmur-wave ${className}`}
      aria-hidden="true" focusable="false" {...props}>
      <path d="M1.5 12h1.2C5 12 5 8 7 8s2.1 10 4.6 10S14 6 16.4 6c2.1 0 2 6 4.9 6h1.2" />
    </svg>
  );
}
