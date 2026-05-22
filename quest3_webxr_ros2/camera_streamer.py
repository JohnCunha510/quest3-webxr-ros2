#!/usr/bin/env python3
"""
Camera Streamer Node
Subscribes to /webcam_image, compresses it, and streams to WebSocket clients on port 8081.
"""

import rclpy
from rclpy.node import Node
from sensor_msgs.msg import Image
from cv_bridge import CvBridge
from ament_index_python.packages import get_package_share_directory
import cv2
import websockets
from websockets.server import serve
import ssl
from pathlib import Path
import asyncio
import threading
from queue import Queue
import json
import logging
import base64
import time

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

ros_to_ws = Queue()

class CameraStreamerNode(Node):
    def __init__(self):
        super().__init__('camera_streamer_node')
        
        # Configuration
        self.topic_name = self.declare_parameter('camera_topic', '/webcam_image').value
        self.quality = self.declare_parameter('jpeg_quality', 85).value
        self.max_fps = self.declare_parameter('stream_fps', 15).value
        
        # State
        self.bridge = CvBridge()
        self.last_frame_time = 0.0

        
        # ROS Subscription
        self.subscription = self.create_subscription(
            Image,
            self.topic_name,
            self.image_callback,
            10
        )
        self.get_logger().info(f"Subscribed to {self.topic_name}.")
        

    def image_callback(self, msg):
        """Callback from ROS. Compresses and broadcasts to WebSocket clients."""
        current_time = time.time()
        
        # Rate Limiting
        if current_time - self.last_frame_time < (1.0 / self.max_fps):
            return
        self.last_frame_time = current_time

        try:
            # Convert ROS Image to OpenCV
            cv_image = self.bridge.imgmsg_to_cv2(msg, desired_encoding="bgr8")
            cv2.imshow('Webcam', cv_image)  # Display the frame in an OpenCV window
            key = cv2.waitKey(1) & 0xFF
            
            if key == ord('q'):
                self.get_logger().info("Quit requested")
                cv2.destroyAllWindows()

            # Compress to JPEG
            encode_param = [int(cv2.IMWRITE_JPEG_QUALITY), self.quality]
            _, encoded_img = cv2.imencode('.jpg', cv_image, encode_param)
            jpeg_bytes = encoded_img.tobytes()
            
            # Prepare Payload
            payload = {
                'type': 'video_frame',
                'timestamp': current_time,
                'data': base64.b64encode(jpeg_bytes).decode('ascii'),
                'width': cv_image.shape[1],
                'height': cv_image.shape[0]
            }
            payload_json = json.dumps(payload)

            ros_to_ws.put(payload_json)
                
        except Exception as e:
            self.get_logger().error(f"Error processing image: {e}")

async def async_run_socket():

    host = '0.0.0.0'
    ws_port = 8081
    wss_port = 8445
    _clients = set()


    async def register_client(websocket, path=None):
        """Register a new WebSocket client"""
        _clients.add(websocket)
        client_addr = f"{websocket.remote_address[0]}:{websocket.remote_address[1]}"
        logger.info(f"New Quest 3 client connected: {client_addr}")
    
    async def unregister_client(websocket):
        """Unregister a WebSocket client"""
        _clients.discard(websocket)
        client_addr = f"{websocket.remote_address[0]}:{websocket.remote_address[1]}"
        logger.info(f"Quest 3 client disconnected: {client_addr}")
    
    async def handle_message(websocket, message):
        """Handle incoming WebSocket messages"""
    
    async def handle_client(websocket, path=None):
        """Handle WebSocket client connection"""
        await register_client(websocket)
        try:
            async for message in websocket:
                await handle_message(websocket, message)
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            await unregister_client(websocket)

    async def start_websocket_servers():
        """Start WebSocket servers (WS and WSS)"""
        # Start regular WebSocket server
        ws_server = await serve(
            handle_client,
            host,
            ws_port,
            ping_interval=30,
            ping_timeout=20
        )
        logger.info(f"WebSocket server started on ws://{host}:{ws_port}")
        
        # Start secure WebSocket server
        try:
            ssl_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            try:
                pkg_share_dir = get_package_share_directory('quest3_webxr_ros2')
                cert_file = Path(pkg_share_dir) / 'webxr_app' / 'cert.pem'
                key_file = Path(pkg_share_dir) / 'webxr_app' / 'key.pem'
            except:
                # Fallback to relative path for development
                cert_file = Path(__file__).parent / '..' / 'webxr_app' / 'cert.pem'
                key_file = Path(__file__).parent / '..' / 'webxr_app' / 'key.pem'
            
            if cert_file.exists() and key_file.exists():
                ssl_context.load_cert_chain(str(cert_file), str(key_file))
                
                wss_server = await serve(
                    handle_client,
                    host,
                    wss_port,
                    ssl=ssl_context,
                    ping_interval=30,
                    ping_timeout=20
                )
                logger.info(f"Secure WebSocket server started on wss://{host}:{wss_port}")
            else:
                logger.warning("SSL certificates not found, WSS server not started")
                
        except Exception as e:
            logger.warning(f"Could not start WSS server: {e}")
        
        return ws_server

    async def broadcast():
        while True:
            payload = await asyncio.to_thread(ros_to_ws.get)

            disconnected = set()

            for client in _clients:
                try:
                    await client.send(payload)
                except websockets.exceptions.ConnectionClosed:
                    disconnected.add(client)

            _clients.difference_update(disconnected)

            
    ws_server = await start_websocket_servers()

    broadcast_task = asyncio.create_task(broadcast())

    try:
        # Keep server running
        await asyncio.Future()  # Run forever
    except KeyboardInterrupt:
        logger.info("Shutdown requested")
    finally:
        ws_server.close()
        await ws_server.wait_closed()


def start_thread():
    # Run the server
    asyncio.run(async_run_socket())

def main():
    rclpy.init()
    node = CameraStreamerNode()

    t = threading.Thread(target=start_thread)
    t.start()

    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()

if __name__ == '__main__':
    main()