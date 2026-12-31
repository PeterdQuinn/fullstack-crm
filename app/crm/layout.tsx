import { headers } from 'next/headers';
import HqShell from '@/app/_hq/HqShell';
import CrmNav from './_components/CrmNav';
export default async function CRMLayout({children}:{children:React.ReactNode}) {
  const embedded=(await headers()).get('x-legion-embedded')==='1';
  return <HqShell embedded={embedded}><CrmNav embedded={embedded} />{children}</HqShell>;
}
