import { createFileRoute } from "@tanstack/react-router";
import { RibbonApp } from "@/components/ribbon-app";

export const Route = createFileRoute("/")({
  component: RibbonApp,
});
