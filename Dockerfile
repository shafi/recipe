FROM python:3.13-slim
WORKDIR /app
COPY app/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app/*.py app/*.html app/*.js app/*.css ./
USER 10001
EXPOSE 8080
CMD ["python","-B","server.py"]
