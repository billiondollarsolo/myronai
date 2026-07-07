import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider, createRouter } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { routeTree } from "./routeTree.gen";
import "./index.css";
const queryClient = new QueryClient({
    defaultOptions: {
        queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
    },
});
const router = createRouter({ routeTree, defaultPreload: "intent", context: { queryClient } });
ReactDOM.createRoot(document.getElementById("root")).render(_jsx(React.StrictMode, { children: _jsxs(QueryClientProvider, { client: queryClient, children: [_jsx(RouterProvider, { router: router }), _jsx(Toaster, { theme: "dark", position: "bottom-right", toastOptions: {
                    style: {
                        background: "hsl(240 6% 12%)",
                        border: "1px solid hsl(240 4% 22%)",
                        color: "hsl(240 5% 96%)",
                    },
                } })] }) }));
