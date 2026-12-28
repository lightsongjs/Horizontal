import { handle, type Env } from '../../server/index'
export const onRequest: PagesFunction<Env> = (c) => handle(c.request, c.env)
