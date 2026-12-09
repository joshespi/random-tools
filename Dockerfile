FROM php:8.5-apache
RUN a2enmod proxy proxy_http
COPY apache/storyvoice-proxy.conf /etc/apache2/conf-enabled/
COPY src/ /var/www/html/
