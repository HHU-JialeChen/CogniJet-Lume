"use client";

import { useCallback } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnConnect,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { FlowNodeType } from "@/lib/api";
import { nodeTypes } from "./nodes";

interface Props {
  nodes: Node[];
  edges: Edge[];
  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  onConnect: OnConnect;
  onNodeClick: (node: Node) => void;
  onAddNode: (type: FlowNodeType, position: { x: number; y: number }) => void;
}

export default function FlowCanvas({
  nodes,
  edges,
  onNodesChange,
  onEdgesChange,
  onConnect,
  onNodeClick,
  onAddNode,
}: Props) {
  const { screenToFlowPosition } = useReactFlow();

  const handleConnect = useCallback<OnConnect>(
    (c: Connection) => {
      onConnect({
        ...c,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      } as Connection);
    },
    [onConnect],
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const type = e.dataTransfer.getData("application/reactflow") as FlowNodeType;
      if (!type) return;
      onAddNode(type, screenToFlowPosition({ x: e.clientX, y: e.clientY }));
    },
    [screenToFlowPosition, onAddNode],
  );

  return (
    <div className="h-full w-full" onDrop={onDrop} onDragOver={(e) => e.preventDefault()}>
      {/* 节点类型名 input/output 与 React Flow 内置类型重名，wrapper 会被套上
          默认黑色边框 / padding / 定宽 / 居中样式；这里覆盖掉，让所有自定义
          节点统一由节点组件内部样式接管外观 */}
      <style>{`
        .react-flow__node-input,
        .react-flow__node-output {
          padding: 0;
          border: none;
          background: transparent;
          width: auto;
          font-size: inherit;
          text-align: inherit;
        }
      `}</style>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={handleConnect}
        onNodeClick={(_, node) => onNodeClick(node)}
        fitView
        proOptions={{ hideAttribution: true }}
        minZoom={0.3}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#cbd5e1" />
        <Controls />
        <MiniMap pannable zoomable nodeColor={(n) => "oklch(0.585 0.233 277.117)"} />
      </ReactFlow>
    </div>
  );
}
