import { headers } from 'next/headers';
import HqShell from '@/app/_hq/HqShell';
import { InsuranceNav } from './insurance-nav';
export default async function InsuranceLayout({children}:{children:React.ReactNode}) {
  const embedded=(await headers()).get('x-legion-embedded')==='1';
  return <HqShell embedded={embedded}><div className="border-b bg-white px-4 py-3"><p className="mb-2 text-sm font-semibold text-teal-900">Peter Quinn / Insurance · Operations</p><InsuranceNav /></div>{children}</HqShell>;
}
