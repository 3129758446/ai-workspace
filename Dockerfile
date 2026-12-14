# 第一阶段：构建 React 项目
FROM node:24-bookworm-slim AS builder

WORKDIR /app

ENV HUSKY=0

# 优先复制依赖配置，利用 Docker 构建缓存
COPY package.json package-lock.json ./

RUN npm ci

# 复制项目源码
COPY . .

# TypeScript 检查及 Vite 生产构建
RUN npm run build


# 第二阶段：生产运行环境
FROM nginx:alpine

# 复制前端构建产物
COPY --from=builder /app/dist /usr/share/nginx/html

# 复制 Nginx 配置
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]