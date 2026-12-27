import { createBrowserRouter, Navigate } from "react-router-dom";
import App from "../pages/chat/ChatPage";
import { DocumentsPage } from "../pages/documents/DocumentsPage";
import { TasksPage } from "../pages/tasks/TasksPage";
import { WorkspaceContentPage } from "../pages/contents/WorkspaceContentPage";
import { WorkspaceLogin, WorkspaceSession } from "../layouts/WorkspaceSession";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <WorkspaceSession />,
    children: [
      { path: "login", element: <WorkspaceLogin /> },
      { index: true, element: <App mode="home" /> },
      { path: "chat/:conversationId", element: <App mode="chat" /> },
      { path: "chat", element: <Navigate to="/" replace /> },
      { path: "documents", element: <DocumentsPage /> },
      { path: "notes", element: <WorkspaceContentPage kind="note" /> },
      { path: "artifacts", element: <WorkspaceContentPage kind="artifact" /> },
      { path: "tasks", element: <TasksPage /> },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
