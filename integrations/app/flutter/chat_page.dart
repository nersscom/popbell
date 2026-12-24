import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

const _server = 'https://popbell.example.com';
const _site = 'site_xxx';

/// The chat page of Popbell:
///
///     Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ChatPage(title: 'G2 drum roaster')));
///
/// Turn on the chat page in the console first. Needs webview_flutter 4 and url_launcher.
class ChatPage extends StatefulWidget {
  const ChatPage({super.key, this.title = '', this.identity});

  /// What the visitor is looking at in the app.
  final String title;

  /// Signed token from your server when the visitor is signed in.
  final String? identity;

  @override
  State<ChatPage> createState() => _ChatPageState();
}

class _ChatPageState extends State<ChatPage> {
  late final WebViewController _web;

  @override
  void initState() {
    super.initState();
    final identity = widget.identity;
    final address = Uri.parse('$_server/chat/$_site').replace(
      queryParameters: {'title': widget.title},
      // Behind "#", so that it never appears in a server's log.
      fragment: identity == null ? null : 'identity=$identity',
    );
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..addJavaScriptChannel('PopbellHost', onMessageReceived: (message) => _receive(message.message))
      ..loadRequest(address);
  }

  void _receive(String text) {
    final Object? data;
    try {
      data = jsonDecode(text);
    } on FormatException {
      return;
    }
    if (!mounted || data is! Map || data['source'] != 'popbell') return;
    switch (data['type']) {
      case 'close':
        Navigator.of(context).pop();
      case 'open':
        final url = Uri.tryParse('${data['url']}');
        if (url != null && url.isScheme('https')) launchUrl(url, mode: LaunchMode.externalApplication);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(body: SafeArea(child: WebViewWidget(controller: _web)));
}
