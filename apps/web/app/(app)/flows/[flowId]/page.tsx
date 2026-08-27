"use client";

import { use } from "react";
import FlowEditor from "@/components/flows/FlowEditor";

export default function FlowEditorPage({
  params,
}: {
  params: Promise<{ flowId: string }>;
}) {
  const { flowId } = use(params);
  return <FlowEditor flowId={Number(flowId)} />;
}
