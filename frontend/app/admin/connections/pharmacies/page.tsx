"use client";

import { ConnectRequestsPage } from "@/components/ConnectRequests";
import { ProviderRequests } from "@/components/ProviderPlatform";

export default function ConnectPharmaciesPage() {
  return (
    <ConnectRequestsPage title="Connect Pharmacies" icon="pill" prefix="provider-request"
                         subtitle="Pharmacies that signed up and want patients to find them. Open their documents and check they are real before approving.">
      {(p) => <ProviderRequests kind="pharmacy" {...p} />}
    </ConnectRequestsPage>
  );
}
