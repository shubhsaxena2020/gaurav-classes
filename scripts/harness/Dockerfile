FROM python:3.13-slim-bookworm
RUN pip install --no-cache-dir reportlab==4.4.10 pypdf==6.6.2 python-docx==1.2.0 openpyxl==3.1.5 python-pptx==1.0.2
ADD https://registry.npmjs.org/opencode-linux-x64/-/opencode-linux-x64-1.19.6.tgz /tmp/oc.tgz
RUN tar -xzf /tmp/oc.tgz -C /usr/local/bin --strip-components=2 package/bin/opencode && chmod 755 /usr/local/bin/opencode
WORKDIR /work
