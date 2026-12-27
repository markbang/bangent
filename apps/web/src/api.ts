import { createClient } from '@bangent/sdk'
import { apiFetch } from './api-fetch'

/** The page's client for `/api`, on this origin, through `apiFetch`. */
export const api = createClient({ fetch: apiFetch, collections: true })
