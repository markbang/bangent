import { createFileRoute } from '@tanstack/react-router'
import { ChatPage } from '../chat/chat-page'

export const Route = createFileRoute('/')({ component: ChatPage })
