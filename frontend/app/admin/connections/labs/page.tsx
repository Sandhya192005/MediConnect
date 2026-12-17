"use client";

import { ConnectRequestsPage } from "@/components/ConnectRequests";
import { ProviderRequests } from "@/components/ProviderPlatform";

export default function ConnectLabsPage() {
  return (
    <ConnectRequestsPage title="Connect Labs" icon="flask" prefix="provider-request"
                         subtitle="Labs that signed up and want patients to find them. Open their documents and check they are real before approving.">
      {(p) => <ProviderRequests kind="lab" {...p} />}
    </ConnectRequestsPage>
  );
}
