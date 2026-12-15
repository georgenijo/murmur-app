import type { ComponentType, SVGProps } from 'react';
import { MurmurWave } from '../ui/MurmurWave';

export function StepHeading({ icon: Icon, title, subtitle, brand = false }: { icon: ComponentType<SVGProps<SVGSVGElement>>; title: string; subtitle: string; brand?: boolean }) {
  return <header className="onboarding-heading"><div className="onboarding-icon">{brand ? <MurmurWave className="murmur-hero-mark" /> : <Icon aria-hidden="true" />}</div><h1 tabIndex={-1}>{title}</h1><p>{subtitle}</p></header>;
}
