<?php
// Run only in a disposable, local WordPress installation with the plugin installed.
$root = getenv('NOA_TEST_WP');
if (PHP_SAPI !== 'cli' || !$root) {
    exit(1);
}
$_SERVER['HTTP_HOST'] = '127.0.0.1';
$_SERVER['SERVER_PROTOCOL'] = 'HTTP/1.1';
$_SERVER['REQUEST_URI'] = '/';
require $root . '/wp-load.php';
if (wp_get_environment_type() !== 'local' || !defined('WP_HTTP_BLOCK_EXTERNAL') || !WP_HTTP_BLOCK_EXTERNAL) {
    throw new RuntimeException('Use an isolated local test installation with external HTTP blocked.');
}

function check_noa($condition, $message) {
    if (!$condition) {
        throw new RuntimeException($message);
    }
    echo "pass: $message\n";
}

function newsroom_request($path, $params, $expected = 200) {
    $request = new WP_REST_Request('POST', $path);
    $request->set_body_params($params);
    $response = rest_do_request($request);
    if ($response->get_status() !== $expected) {
        throw new RuntimeException($path . ' returned ' . $response->get_status() . ': ' . wp_json_encode($response->get_data()));
    }
    return $response->get_data();
}

function test_user($role) {
    $id = wp_insert_user(array(
        'user_login' => uniqid('noa_'), 'role' => $role,
        'user_pass' => wp_generate_password(), 'display_name' => "Test $role",
    ));
    if (is_wp_error($id)) {
        throw new RuntimeException($id->get_error_message());
    }
    return $id;
}

$author = test_user('author');
$editor = test_user('editor');
wp_set_current_user($author);
$id = wp_insert_post(array('post_title' => 'A story', 'post_content' => 'Original', 'post_status' => 'publish'));
check_noa(get_post_status($id) === 'pending', 'unapproved direct publication falls back to pending');
wp_publish_post($id);
check_noa(get_post_status($id) === 'pending', 'direct core publish cannot leave an unapproved story live');
$post_path = "/wp/v2/posts/$id";
$approval_path = "/noa/v1/posts/$id/approve";
$publish = array('status' => 'publish');
newsroom_request($post_path, $publish, 409);
newsroom_request($post_path, array('status' => 'future', 'date' => gmdate('c', time() + 3600)), 409);
newsroom_request($approval_path, array('version' => 'forged'), 403);
check_noa(!get_post_meta($id, '_noa_editor_approval', true), 'author cannot publish, schedule or approve');

$draft = newsroom_request($post_path, array('meta' => array(
    '_noa_sponsored' => true, '_noa_ai_helped' => true, '_noa_editor_approval' => 'forged',
)));
check_noa(empty($draft['noaReview']['approved']) && !get_post_meta($id, '_noa_editor_approval', true), 'approval cannot be forged as REST metadata');
wp_set_current_user($editor);
newsroom_request($approval_path, array('version' => $draft['noaReview']['version']), 400);
$updated = newsroom_request($post_path, array('meta' => array('_noa_sponsor_name' => '  Example <b>Co</b>  ')));
check_noa($updated['meta']['_noa_sponsor_name'] === 'Example Co' && $updated['meta']['_noa_ai_helped'], 'sponsor required and sanitized, AI flag preserved');
newsroom_request($approval_path, array('version' => $draft['noaReview']['version']), 409);
$record = newsroom_request($approval_path, array('version' => $updated['noaReview']['version']));
check_noa($record['editorId'] === $editor && $record['name'] === 'Test editor' && strtotime($record['at']) > time() - 60, 'saved version approved by authenticated editor at server time');
newsroom_request($post_path, $publish + array('meta' => array('_noa_ai_helped' => false)), 409);
newsroom_request($post_path, $publish + array('content' => 'Changed'), 409);
newsroom_request($post_path, $publish + array('featured_media' => 123), 409);
$changed = newsroom_request($post_path, array('content' => 'Changed'));
check_noa(!$changed['noaReview']['approved'], 'changes invalidate approval');
newsroom_request($post_path, $publish, 409);
newsroom_request($approval_path, array('version' => $changed['noaReview']['version']));
$published = newsroom_request($post_path, $publish);
check_noa($published['status'] === 'publish', 'approved post publishes');
$public = rest_do_request(new WP_REST_Request('GET', $post_path))->get_data();
check_noa(!isset($public['noaReview']), 'review identity stays out of public REST');

if (function_exists('graphql')) {
    $result = graphql(array('query' => '{ post(id: "' . $id . '", idType: DATABASE_ID) { noaSponsored noaSponsorName noaAiHelped } }'));
    check_noa($result['data']['post'] === array(
        'noaSponsored' => true, 'noaSponsorName' => 'Example Co', 'noaAiHelped' => true,
    ), 'WPGraphQL exposes the reader fields');
}

wp_set_current_user($author);
newsroom_request($post_path, array('content' => 'Unchecked rewrite'), 409);
newsroom_request($post_path, array('meta' => array('_noa_sponsored' => false)), 409);
check_noa(get_post($id)->post_content === 'Changed', 'author cannot replace approved copy or remove disclosure on a live story');
wp_set_current_user($editor);
$correction = newsroom_request($post_path, array('content' => 'Reviewed correction'));
check_noa($correction['noaReview']['approved']['editorId'] === $editor
    && $correction['noaReview']['version'] !== $published['noaReview']['version'], 'live editor correction records the updated approval');

$scheduled = wp_insert_post(array('post_title' => 'Scheduled', 'post_status' => 'draft'));
$_POST = array('noa_nonce' => wp_create_nonce("noa_review_$scheduled"), 'noa_approve' => 'on', 'noa_ai_helped' => 'on');
wp_update_post(array('ID' => $scheduled, 'post_title' => 'Scheduled update'));
$_POST = array();
$future = gmdate('Y-m-d H:i:s', time() + 3600);
wp_update_post(array(
    'ID' => $scheduled, 'post_status' => 'future', 'edit_date' => true,
    'post_date_gmt' => $future, 'post_date' => get_date_from_gmt($future),
));
check_noa(get_post_status($scheduled) === 'future' && get_post_meta($scheduled, '_noa_ai_helped', true), 'classic editor can approve a draft and schedule it');
update_post_meta($scheduled, '_noa_ai_helped', false);
do_action('publish_future_post', $scheduled);
check_noa(get_post_status($scheduled) === 'pending', 'cron stops stale approval');

foreach (array('wp_handle_upload_prefilter', 'wp_handle_sideload_prefilter') as $hook) {
    foreach (array('picture.jpg', 'footage.mp4') as $name) {
        $file = array('name' => $name, 'type' => 'application/octet-stream');
        $_POST = array();
        check_noa(isset(apply_filters($hook, $file)['error']), "$hook rejects unconfirmed $name");
        $_POST['noa_real_media'] = '1';
        check_noa(!isset(apply_filters($hook, $file)['error']), "$hook accepts confirmed $name");
    }
    $_POST = array();
    check_noa(!isset(apply_filters($hook, array('name' => 'notes.pdf'))['error']), "$hook leaves documents alone");
}
